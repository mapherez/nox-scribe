package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	noxauth "github.com/mapherez/nox-auth/client"
)

const callbackPath = "/auth/nox/callback"

type authConfig struct{ Issuer, Origin, ClientID, Secret string }
type principal struct {
	Subject, Email, Name string
	Owner                bool
	RenewLogin           bool
}
type server struct {
	db           *sql.DB
	dataDir      string
	ownerEmail   string
	auth         *noxauth.Client
	authConfig   authConfig
	sessionMu    sync.Mutex
	sessionCache map[string]*noxauth.Session
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, e := rand.Read(b); e != nil {
		panic(e)
	}
	return hex.EncodeToString(b)
}
func tokenHash(v string) string { h := sha256.Sum256([]byte(v)); return hex.EncodeToString(h[:]) }
func env(k, fallback string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return fallback
}

func setup(ctx context.Context, dataDir string) error {
	db, err := openDB(dataDir)
	if err != nil {
		return err
	}
	defer db.Close()
	issuer := strings.TrimRight(os.Getenv("NOX_AUTH_PUBLIC_URL"), "/")
	origin := strings.TrimRight(os.Getenv("NOX_SCRIBE_PUBLIC_URL"), "/")
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("NOX_SCRIBE_PUBLIC_URL must be an HTTP(S) origin")
	}
	var raw string
	err = db.QueryRow("SELECT value FROM config WHERE key='auth'").Scan(&raw)
	var c authConfig
	if err == nil {
		if e := json.Unmarshal([]byte(raw), &c); e != nil {
			return e
		}
		if c.Issuer != issuer {
			return errors.New("NoX Auth issuer changed; restore the enrolled issuer")
		}
	}
	if err != nil {
		c = authConfig{Issuer: issuer, Origin: origin, ClientID: "nox-scribe-" + randomHex(6), Secret: noxauth.GenerateSecret()}
	}
	c.Origin = origin
	if _, err = noxauth.New(noxauth.Config{Issuer: c.Issuer, ClientID: c.ClientID, ClientSecret: c.Secret, SocketPath: env("NOX_AUTH_SOCKET", "/run/nox-suite/nox-auth.sock")}); err != nil {
		return err
	}
	b, _ := json.Marshal(c)
	if _, err = db.Exec("INSERT INTO config(key,value) VALUES('auth',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", string(b)); err != nil {
		return err
	}
	for {
		attempt, cancel := context.WithTimeout(ctx, 10*time.Second)
		err = noxauth.Register(attempt, env("NOX_AUTH_ADMIN_SOCKET", "/run/nox-auth-admin/control.sock"), c.ClientID, []string{origin + callbackPath}, c.Secret, false)
		cancel()
		if err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("NoX Auth setup unavailable: %w", err)
		case <-time.After(time.Second):
		}
	}
}

func newServer(dataDir string) (*server, error) {
	db, err := openDB(dataDir)
	if err != nil {
		return nil, err
	}
	var raw string
	if err = db.QueryRow("SELECT value FROM config WHERE key='auth'").Scan(&raw); err != nil {
		db.Close()
		return nil, errors.New("run auth-setup before starting nox-scribe")
	}
	var c authConfig
	if err = json.Unmarshal([]byte(raw), &c); err != nil {
		db.Close()
		return nil, err
	}
	auth, err := noxauth.New(noxauth.Config{Issuer: c.Issuer, ClientID: c.ClientID, ClientSecret: c.Secret, SocketPath: env("NOX_AUTH_SOCKET", "/run/nox-suite/nox-auth.sock")})
	if err != nil {
		db.Close()
		return nil, err
	}
	owner := strings.ToLower(strings.TrimSpace(os.Getenv("NOX_SCRIBE_OWNER_EMAIL")))
	if owner == "" {
		db.Close()
		return nil, errors.New("set NOX_SCRIBE_OWNER_EMAIL")
	}
	return &server{db: db, dataDir: dataDir, ownerEmail: owner, auth: auth, authConfig: c, sessionCache: map[string]*noxauth.Session{}}, nil
}

func (s *server) loginStart(w http.ResponseWriter, r *http.Request) {
	s.db.Exec("DELETE FROM login_tx WHERE created<?", time.Now().Add(-10*time.Minute).Unix())
	returnPath := r.URL.Query().Get("return_to")
	if returnPath == "" {
		returnPath = "/"
	}
	if len(returnPath) > 2048 || !noxauth.SafeReturnPath(returnPath) {
		http.Error(w, "invalid return path", 400)
		return
	}
	tx, location, err := s.auth.Begin(s.authConfig.Origin+callbackPath, returnPath)
	if err != nil {
		http.Error(w, "login unavailable", 503)
		return
	}
	if r.URL.Query().Get("account") == "choose" {
		authorize, parseErr := url.Parse(location)
		if parseErr != nil {
			http.Error(w, "Não foi possível iniciar a sessão.", 503)
			return
		}
		q := authorize.Query()
		q.Set("prompt", "select_account")
		authorize.RawQuery = q.Encode()
		location = authorize.String()
	}
	id := randomHex(32)
	b, _ := json.Marshal(tx)
	if _, err = s.db.Exec("INSERT INTO login_tx(id,value,created) VALUES(?,?,?)", tokenHash(id), string(b), time.Now().Unix()); err != nil {
		http.Error(w, "login unavailable", 503)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "scribe_login", Value: id, Path: "/auth/nox", HttpOnly: true, Secure: strings.HasPrefix(s.authConfig.Origin, "https://"), SameSite: http.SameSiteLaxMode, MaxAge: 600})
	http.Redirect(w, r, location, http.StatusFound)
}

func (s *server) loginCallback(w http.ResponseWriter, r *http.Request) {
	cookie, err := r.Cookie("scribe_login")
	if err != nil {
		http.Error(w, "login expired", 403)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "scribe_login", Path: "/auth/nox", MaxAge: -1, HttpOnly: true})
	var raw string
	key := tokenHash(cookie.Value)
	if err = s.db.QueryRow("SELECT value FROM login_tx WHERE id=?", key).Scan(&raw); err != nil {
		http.Error(w, "login expired", 403)
		return
	}
	s.db.Exec("DELETE FROM login_tx WHERE id=?", key)
	var tx noxauth.Transaction
	if err = json.Unmarshal([]byte(raw), &tx); err != nil {
		http.Error(w, "login expired", 403)
		return
	}
	creds, err := s.auth.Complete(r.Context(), s.authConfig.Origin+callbackPath, tx, r.URL.Query())
	if err != nil {
		http.Error(w, "login refused", 403)
		return
	}
	id := randomHex(32)
	b, _ := json.Marshal(creds)
	if _, err = s.db.Exec("INSERT INTO sessions(id,credentials,created) VALUES(?,?,?)", tokenHash(id), string(b), time.Now().Unix()); err != nil {
		http.Error(w, "session unavailable", 503)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "scribe_session", Value: id, Path: "/", HttpOnly: true, Secure: strings.HasPrefix(s.authConfig.Origin, "https://"), SameSite: http.SameSiteLaxMode, MaxAge: 365 * 24 * 3600})
	http.Redirect(w, r, tx.ReturnPath, http.StatusFound)
}

func (s *server) current(r *http.Request) (principal, string, noxauth.Credentials, error) {
	cookie, err := r.Cookie("scribe_session")
	if err != nil {
		return principal{}, "", noxauth.Credentials{}, noxauth.ErrDenied
	}
	key := tokenHash(cookie.Value)
	var raw string
	if err = s.db.QueryRow("SELECT credentials FROM sessions WHERE id=?", key).Scan(&raw); err != nil {
		return principal{}, key, noxauth.Credentials{}, noxauth.ErrDenied
	}
	var creds noxauth.Credentials
	if err = json.Unmarshal([]byte(raw), &creds); err != nil {
		return principal{}, key, creds, err
	}
	s.sessionMu.Lock()
	session := s.sessionCache[key]
	if session == nil {
		if len(s.sessionCache) >= 1024 {
			clear(s.sessionCache)
		}
		session = noxauth.NewSession(creds)
		s.sessionCache[key] = session
	}
	s.sessionMu.Unlock()
	decision, err := session.Authenticate(r.Context(), s.auth)
	if err != nil {
		if errors.Is(err, noxauth.ErrDenied) {
			s.db.Exec("DELETE FROM sessions WHERE id=?", key)
			s.sessionMu.Lock()
			delete(s.sessionCache, key)
			s.sessionMu.Unlock()
		}
		return principal{}, key, creds, err
	}
	updated := session.Snapshot()
	if updated.ExpiresAt != creds.ExpiresAt || updated.Identity != creds.Identity {
		b, _ := json.Marshal(updated)
		s.db.Exec("UPDATE sessions SET credentials=? WHERE id=?", string(b), key)
	}
	p := principal{Subject: decision.Identity.Subject, Email: strings.ToLower(decision.Identity.Email), Name: decision.Identity.Name}
	p.Owner = p.Email == s.ownerEmail
	p.RenewLogin = !time.Now().Before(updated.BrowserRenewAt)
	return p, key, updated, nil
}

func (s *server) protected(next func(http.ResponseWriter, *http.Request, principal)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" && r.Method != "HEAD" {
			if r.Header.Get("X-Nox-Scribe") != "1" {
				http.Error(w, "missing request header", 403)
				return
			}
			if origin := r.Header.Get("Origin"); origin != "" && origin != s.authConfig.Origin {
				http.Error(w, "invalid origin", 403)
				return
			}
		}
		p, _, _, err := s.current(r)
		if err != nil {
			if errors.Is(err, noxauth.ErrDenied) {
				writeError(w, 401, "Sign in with NoX Login")
			} else {
				writeError(w, 503, "NoX Auth is unavailable")
			}
			return
		}
		next(w, r, p)
	}
}

func (s *server) logout(w http.ResponseWriter, r *http.Request, p principal) {
	_, key, creds, err := s.current(r)
	if err != nil {
		writeError(w, 401, "not signed in")
		return
	}
	if err = s.auth.Logout(r.Context(), creds, false); err != nil {
		writeError(w, 503, "logout unavailable")
		return
	}
	s.db.Exec("DELETE FROM sessions WHERE id=?", key)
	s.sessionMu.Lock()
	delete(s.sessionCache, key)
	s.sessionMu.Unlock()
	http.SetCookie(w, &http.Cookie{Name: "scribe_session", Path: "/", MaxAge: -1, HttpOnly: true})
	w.WriteHeader(204)
}

func staticHandler() http.Handler {
	root := env("NOX_SCRIBE_WEB_DIR", "/srv/nox-scribe/web")
	files := http.FileServer(http.Dir(root))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.ServeFile(w, r, filepath.Join(root, "index.html"))
			return
		}
		path := filepath.Join(root, filepath.Clean(r.URL.Path))
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			files.ServeHTTP(w, r)
			return
		}
		http.ServeFile(w, r, filepath.Join(root, "index.html"))
	})
}

func Setup(ctx context.Context, dataDir string) error { return setup(ctx, dataDir) }
func NewServer(dataDir string) (*server, error)       { return newServer(dataDir) }
func (s *server) Routes() http.Handler                { return s.routes() }
