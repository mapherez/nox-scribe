package app

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestTranslationFromUploadToExport(t *testing.T) {
	const translated = "Olá, {name}!"
	var unavailable atomic.Bool
	fixture := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/team/v1/models" && r.Header.Get("Authorization") == "Bearer fixture-key" {
			if unavailable.Load() {
				w.Write([]byte(`{"data":[{"id":"unwanted"}]}`))
				return
			}
			w.Write([]byte(`{"data":[{"id":"unwanted"},{"id":"fixture-model"}]}`))
			return
		}
		var payload struct {
			Model    string
			Messages []struct{ Role, Content string }
		}
		if unavailable.Load() || r.Method != "POST" || r.URL.Path != "/team/v1/chat/completions" ||
			r.Header.Get("Authorization") != "Bearer fixture-key" ||
			json.NewDecoder(r.Body).Decode(&payload) != nil || payload.Model != "fixture-model" ||
			len(payload.Messages) != 2 || !strings.Contains(payload.Messages[1].Content, "Hello, {name}!") {
			t.Errorf("unexpected chat request at %s", r.URL.Path)
			http.Error(w, "unexpected chat request", 400)
			return
		}
		writeJSON(w, 200, map[string]any{"choices": []any{map[string]any{
			"finish_reason": "stop",
			"message":       map[string]string{"role": "assistant", "content": translated},
		}}})
	}))
	defer fixture.Close()

	dir := t.TempDir()
	db, err := openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db, dataDir: dir}
	owner := principal{Subject: "fixture-owner", Owner: true}
	call := func(handler func(http.ResponseWriter, *http.Request, principal), r *http.Request, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		handler(w, r, owner)
		if w.Code != status {
			t.Fatalf("%s %s: %d %s", r.Method, r.URL.Path, w.Code, w.Body.String())
		}
		return w
	}
	var project project
	profile := `{"name":"Sample","kind":"general","source_lang":"en","target_lang":"pt-PT","model":"old-project"}`
	w := call(s.createProject, httptest.NewRequest("POST", "/api/projects", strings.NewReader(profile)), 201)
	if err := json.Unmarshal(w.Body.Bytes(), &project); err != nil {
		t.Fatal(err)
	}
	glossaryID := "project-" + project.ID
	term := httptest.NewRequest("POST", "/api/glossaries/"+glossaryID+"/terms", strings.NewReader(`{"source":"Hello","target":"Olá","mode":"translate"}`))
	term.SetPathValue("glossary", glossaryID)
	call(s.addTerm, term, 201)
	var form bytes.Buffer
	writer := multipart.NewWriter(&form)
	for key, value := range map[string]string{"mode": "translation", "format": "txt", "source_text": "Hello, {name}!"} {
		if err := writer.WriteField(key, value); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	upload := httptest.NewRequest("POST", "/api/projects/"+project.ID+"/documents", &form)
	upload.Header.Set("Content-Type", writer.FormDataContentType())
	upload.SetPathValue("project", project.ID)
	var uploaded struct{ ID string }
	w = call(s.createDocument, upload, 201)
	if err := json.Unmarshal(w.Body.Bytes(), &uploaded); err != nil {
		t.Fatal(err)
	}
	documentRequest := func(method, suffix, body string) *http.Request {
		r := httptest.NewRequest(method, "/api/documents/"+uploaded.ID+suffix, strings.NewReader(body))
		r.SetPathValue("document", uploaded.ID)
		return r
	}
	t.Setenv("NOX_SCRIBE_DATA_DIR", dir)
	t.Setenv("OMLX_BASE_URL", "http://127.0.0.1:1/v1")
	t.Setenv("OMLX_API_KEY", "wrong")
	call(s.setWorkspaceSettings, httptest.NewRequest("PATCH", "/api/settings", strings.NewReader(`{"base_url":"`+fixture.URL+`/team/v1/","api_key":"fixture-key","model":"fixture-model"}`)), 204)
	runWorker := func() { runWorkerOnce(t) }
	runWorker()
	approve := documentRequest("PATCH", "/blocks/b0", `{"action":"approve","target":""}`)
	approve.SetPathValue("block", "b0")
	call(s.updateBlock, approve, 400)
	call(s.createJob, documentRequest("POST", "/jobs", `{"kind":"translate","model":"old-task"}`), 201)
	if _, err = db.Exec("UPDATE jobs SET model='old-queue' WHERE kind='translate'"); err != nil {
		t.Fatal(err)
	}
	unavailable.Store(true)
	runWorker()
	var jobID, status, message string
	if err = db.QueryRow("SELECT id,status,error FROM jobs WHERE kind='translate'").Scan(&jobID, &status, &message); err != nil || status != "failed" || !strings.Contains(message, "indisponível") {
		t.Fatal(status, message, err)
	}
	unavailable.Store(false)
	resume := httptest.NewRequest("POST", "/api/jobs/"+jobID+"/resume", nil)
	resume.SetPathValue("job", jobID)
	call(s.resumeJob, resume, 204)
	runWorker()
	w = call(s.listJobs, documentRequest("GET", "/jobs", ""), 200)
	var jobs []job
	if err := json.Unmarshal(w.Body.Bytes(), &jobs); err != nil || len(jobs) == 0 || jobs[0].Kind != "translate" || jobs[0].Status != "done" || jobs[0].Model != "fixture-model" {
		t.Fatalf("translation job: %s", w.Body.String())
	}
	w = call(s.getDocument, documentRequest("GET", "", ""), 200)
	var doc document
	if err := json.Unmarshal(w.Body.Bytes(), &doc); err != nil || len(doc.Blocks) != 1 || doc.Blocks[0].Target != translated {
		t.Fatalf("document after translation: %s", w.Body.String())
	}
	call(s.createJob, documentRequest("POST", "/jobs", `{"kind":"export","format":"txt"}`), 201)
	runWorker()
	w = call(s.listExports, documentRequest("GET", "/exports", ""), 200)
	var exports []struct{ ID string }
	if err := json.Unmarshal(w.Body.Bytes(), &exports); err != nil || len(exports) != 1 {
		t.Fatalf("exports: %s", w.Body.String())
	}
	download := httptest.NewRequest("GET", "/api/exports/"+exports[0].ID, nil)
	download.SetPathValue("export", exports[0].ID)
	if got := call(s.downloadExport, download, 200).Body.String(); got != translated {
		t.Fatalf("exported %q, want %q", got, translated)
	}
}

func runWorkerOnce(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	t.Helper()
	cmd := exec.CommandContext(ctx, "python3", "-B", filepath.Join("..", "..", "worker", "scribe_worker.py"), "--once")
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("worker: %v: %s", err, output)
	}
}
