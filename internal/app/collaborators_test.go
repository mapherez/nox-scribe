package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	noxauth "github.com/mapherez/nox-auth/client"
)

func TestDirectoryAndFirstVerifiedVisit(t *testing.T) {
	dir := t.TempDir()
	db, err := openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []string{
		"INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Shared','general','en','pt',1),('other','Private','general','en','pt',1)",
		"INSERT INTO members(project_id,email,subject,role) VALUES('p','existing@example.test','established','reader'),('other','private@example.test','','editor')",
	} {
		if _, err = db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db, ownerEmail: "owner@example.test"}
	owner := principal{Owner: true, Subject: "owner", Email: s.ownerEmail}
	reader := principal{Subject: "new-id", Email: "new@example.test", Name: "Nova"}
	call := func(handler func(http.ResponseWriter, *http.Request, principal), identity principal, method, body, project, email string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/", strings.NewReader(body))
		r.SetPathValue("project", project)
		r.SetPathValue("email", email)
		w := httptest.NewRecorder()
		handler(w, r, identity)
		if w.Code != want {
			t.Fatalf("want %d got %d: %s", want, w.Code, w.Body.String())
		}
		return w
	}
	list := func(identity principal) map[string]collaborator {
		t.Helper()
		w := call(s.listCollaborators, identity, "GET", "", "", "", 200)
		var entries []collaborator
		if err := json.Unmarshal(w.Body.Bytes(), &entries); err != nil {
			t.Fatal(err)
		}
		m := map[string]collaborator{}
		for _, p := range entries {
			m[p.Email] = p
		}
		return m
	}
	if len(list(owner)) != 2 {
		t.Fatal("existing project members were not migrated")
	}
	call(s.addCollaborator, reader, "POST", `{"email":"new@example.test"}`, "", "", 403)
	call(s.addCollaborator, owner, "POST", `{"email":"Owner <owner@example.test>"}`, "", "", 400)
	call(s.addCollaborator, owner, "POST", `{"email":" NEW@example.test "}`, "", "", 201)
	call(s.addCollaborator, owner, "POST", `{"email":"new@example.test"}`, "", "", 409)
	person := list(owner)[reader.Email]
	if len(person.Projects) != 0 || person.LastAccess != 0 {
		t.Fatal("adding someone fabricated an assignment or login")
	}
	w := httptest.NewRecorder()
	s.routes().ServeHTTP(w, httptest.NewRequest("GET", "/api/me", nil))
	if w.Code != 401 {
		t.Fatalf("directory creation granted a session: %d", w.Code)
	}
	call(s.setMember, owner, "PUT", `{"role":"reader"}`, "p", reader.Email, 200)
	call(s.me, reader, "GET", "", "", "", 200)
	person = list(owner)[reader.Email]
	if person.LastAccess == 0 || person.Name != reader.Name || person.Projects["p"] != "reader" {
		t.Fatalf("first visit: %+v", person)
	}
	if _, err := s.role(principal{Subject: "another-subject", Email: reader.Email}, "p"); err == nil {
		t.Fatal("verified identity was not bound")
	}
	if visible := list(reader); len(visible) != 2 || visible["private@example.test"].Email != "" {
		t.Fatalf("private project disclosed: %+v", visible)
	}
	call(s.setMember, owner, "PUT", `{"role":"editor"}`, "other", reader.Email, 200)
	if role, err := s.role(reader, "other"); err != nil || role != "editor" {
		t.Fatal("new assignment did not honor verified identity")
	}
	call(s.removeCollaborator, reader, "DELETE", "", "", reader.Email, 403)
	call(s.removeCollaborator, owner, "DELETE", "", "", reader.Email, 204)
	if _, err = s.role(reader, "p"); err == nil {
		t.Fatal("removal left a project grant behind")
	}
	if _, found := list(owner)[reader.Email]; found {
		t.Fatal("removal left directory record")
	}
}

func TestLoginStartChoosesAccountOnlyOnRequest(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	conf := authConfig{Issuer: "https://auth.example.test", Origin: "https://scribe.example.test", ClientID: "scribe-test", Secret: noxauth.GenerateSecret()}
	auth, err := noxauth.New(noxauth.Config{Issuer: conf.Issuer, ClientID: conf.ClientID, ClientSecret: conf.Secret, SocketPath: "/nonexistent-test-socket"})
	if err != nil {
		t.Fatal(err)
	}
	s := server{db: db, authConfig: conf, auth: auth}
	for _, choice := range []string{"", "choose"} {
		r := httptest.NewRequest("GET", "/auth/nox/start?return_to=%2F%3Fpage%3Dpeople&account="+choice, nil)
		w := httptest.NewRecorder()
		s.loginStart(w, r)
		location, err := url.Parse(w.Header().Get("Location"))
		if w.Code != 302 || err != nil || location.Host != "auth.example.test" {
			t.Fatalf("login redirect: %d %v", w.Code, err)
		}
		q := location.Query()
		if (q.Get("prompt") == "select_account") != (choice == "choose") || q.Get("code_challenge") == "" || q.Get("state") == "" {
			t.Fatal("login selection or browser binding lost")
		}
		var raw string
		cookies := w.Result().Cookies()
		if len(cookies) != 1 || db.QueryRow("SELECT value FROM login_tx WHERE id=?", tokenHash(cookies[0].Value)).Scan(&raw) != nil {
			t.Fatal("missing transaction")
		}
		var tx noxauth.Transaction
		if json.Unmarshal([]byte(raw), &tx) != nil || tx.ReturnPath != "/?page=people" {
			t.Fatal("deep link lost on login")
		}
	}
}

func TestWorkspaceModelPrecedenceAndPermissions(t *testing.T) {
	t.Setenv("OMLX_DEFAULT_MODEL", "server-model")
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := server{db: db}
	if _, err = db.Exec("INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Shared','general','en','pt',1)"); err != nil {
		t.Fatal(err)
	}
	wantModel := func(want string) {
		t.Helper()
		got, err := s.jobModel("p")
		if err != nil || got != want {
			t.Fatalf("model=%q want %q (%v)", got, want, err)
		}
	}
	set := func(owner bool, value string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		s.setWorkspaceSettings(w, httptest.NewRequest("PATCH", "/", strings.NewReader(value)), principal{Owner: owner})
		if w.Code != want {
			t.Fatalf("settings %d: %s", w.Code, w.Body.String())
		}
	}
	wantModel("server-model")
	set(false, `{"model":"unauthorized"}`, 403)
	wantModel("server-model")
	set(true, `{"model":"workspace-model"}`, 204)
	wantModel("workspace-model")
	if _, err = db.Exec("UPDATE projects SET model='project-model'"); err != nil {
		t.Fatal(err)
	}
	wantModel("project-model")
	if _, err = db.Exec("UPDATE projects SET model=''"); err != nil {
		t.Fatal(err)
	}
	set(true, `{"model":""}`, 204)
	wantModel("server-model")
}
