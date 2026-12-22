package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEditorDecisionsAndPermissions(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db}
	owner := principal{Owner: true, Subject: "owner"}
	reader := principal{Subject: "reader", Email: "reader@example.test"}
	for _, query := range []string{
		"INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Atlas','technical','en','pt-PT',1),('private','Private','general','en','pt',1)",
		"INSERT INTO members(project_id,email,subject,role) VALUES('p','reader@example.test','reader','reader')",
		"INSERT INTO memories(id,name,owner_subject,created) VALUES('project-p','Atlas','owner',1)",
		"INSERT INTO documents(id,project_id,name,format,mode,source_file,status,created) VALUES('d','p','Contract','txt','review','','ready',1),('private-doc','private','Private','txt','translation','','ready',1)",
	} {
		if _, err = db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	initial := "[" + strings.Join([]string{
		`{"id":"a","source":"first 42","target":"A 45","status":"suggested","suggestion":{"proposed":"A 42"}}`,
		`{"id":"b","source":"second","target":"B","status":"suggested","suggestion":{"proposed":"B2"}}`,
		`{"id":"space","source":"\n\n","target":"\n\n","status":"protected"}`,
		`{"id":"code","source":"echo","target":"echo","status":"pending","meta":{"kind":"code"}}`,
	}, ",") + "]"
	if _, err = db.Exec("UPDATE documents SET blocks=? WHERE id='d'", initial); err != nil {
		t.Fatal(err)
	}
	get := func(tag string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/documents/d", nil)
		r.SetPathValue("document", "d")
		r.Header.Set("If-None-Match", tag)
		w := httptest.NewRecorder()
		s.getDocument(w, r, reader)
		return w
	}
	initialVersion := get("").Header().Get("ETag")
	if initialVersion == "" || get(initialVersion).Code != http.StatusNotModified {
		t.Fatal("unchanged document returned its whole payload")
	}
	readList := func(p principal) []document {
		t.Helper()
		w := httptest.NewRecorder()
		s.listDocuments(w, httptest.NewRequest("GET", "/api/documents", nil), p)
		var ds []document
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &ds) != nil {
			t.Fatal(w.Body.String())
		}
		return ds
	}
	ds := readList(reader)
	if len(ds) != 1 || ds[0].ID != "d" || *ds[0].Progress != (editorialProgress{Total: 2, Translated: 2, Suggestions: 2}) {
		t.Fatalf("incorrect accessible work: %+v", ds)
	}
	if len(readList(principal{Subject: "unknown"})) != 0 {
		t.Fatal("unassigned user saw documents")
	}
	patch := func(p principal, id, body string, status int) block {
		t.Helper()
		r := httptest.NewRequest("PATCH", "/", strings.NewReader(body))
		r.SetPathValue("document", "d")
		r.SetPathValue("block", id)
		w := httptest.NewRecorder()
		s.updateBlock(w, r, p)
		if w.Code != status {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
		var b block
		if status == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &b); err != nil {
				t.Fatal(err)
			}
		}
		return b
	}
	memoryCount := func(want int) {
		t.Helper()
		var n int
		if err := db.QueryRow("SELECT COUNT(*) FROM memory_entries").Scan(&n); err != nil || n != want {
			t.Fatalf("memory=%d, want %d, err=%v", n, want, err)
		}
	}
	patch(reader, "a", `{"action":"approve","target":"A 42"}`, 403)
	patch(owner, "code", `{"action":"edit","target":"x"}`, 400)
	b := patch(owner, "a", `{"action":"apply_suggestion","base_target":"A 45","proposal":"A 42"}`, 200)
	if b.Target != "A 42" || b.Suggestion != nil || b.Status != "edited" {
		t.Fatalf("applied=%+v", b)
	}
	if changed := get(initialVersion); changed.Code != 200 || changed.Header().Get("ETag") == initialVersion {
		t.Fatal("new version was not visible to a reader")
	}
	memoryCount(0)
	patch(owner, "a", `{"action":"apply_suggestion","proposal":"A 42"}`, 409)
	patch(owner, "b", `{"action":"edit","target":"My B","base_target":"B"}`, 200)
	patch(owner, "b", `{"action":"apply_suggestion","proposal":"B2"}`, 409)
	b = patch(owner, "b", `{"action":"reject_suggestion","base_target":"My B","proposal":"B2"}`, 200)
	if b.Target != "My B" || b.Suggestion != nil {
		t.Fatalf("rejection discarded text: %+v", b)
	}
	patch(owner, "b", `{"action":"edit","target":"stale","base_target":"B"}`, 409)
	patch(owner, "a", `{"action":"approve","target":"A 42"}`, 200)
	patch(owner, "a", `{"action":"approve","target":"A 42"}`, 200)
	memoryCount(0)
	if p := readList(reader)[0].Progress; p.Approved != 1 || p.Suggestions != 0 {
		t.Fatalf("resolved summary %+v", p)
	}
}

func TestImportConfirmationQueuesOnlyRequestedWork(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db}
	p := principal{Owner: true}
	for _, q := range []string{
		"INSERT INTO projects(id,name,kind,source_lang,target_lang,model,created) VALUES('p','P','general','en','pt','test',1)",
		"INSERT INTO documents(id,project_id,name,format,mode,source_file,status,created) VALUES('d','p','D','docx','review','','needs_confirmation',1)",
		"INSERT INTO jobs(id,document_id,project_id,kind,status,created,updated) VALUES('j','d','p','review','waiting_import',1,1)",
	} {
		if _, err = db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	call := func(handler func(http.ResponseWriter, *http.Request, principal), body string, want int) {
		t.Helper()
		r := httptest.NewRequest("POST", "/", strings.NewReader(body))
		r.SetPathValue("document", "d")
		w := httptest.NewRecorder()
		handler(w, r, p)
		if w.Code != want {
			t.Fatalf("status %d: %s", w.Code, w.Body.String())
		}
	}
	call(s.confirmDocument, "", 204)
	call(s.confirmDocument, "", 409)
	call(s.createJob, `{"kind":"review"}`, 409)
	var n int
	if err = db.QueryRow("SELECT count(*) FROM jobs WHERE kind='review' AND status='queued'").Scan(&n); err != nil || n != 1 {
		t.Fatalf("queued=%d err=%v", n, err)
	}
}

func TestTermExampleRespectsDocumentAccess(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db}
	for _, q := range []string{
		"INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('allowed','Shared','technical','en','pt',1),('private','Secret','general','en','pt',2)",
		"INSERT INTO glossaries(id,name,owner_subject,created) VALUES('g','Terms','collab',1)",
		"INSERT INTO glossary_terms(id,glossary_id,source,target,mode) VALUES('t','g','Valve','válvula','translate')",
		"INSERT INTO project_glossaries VALUES('allowed','g'),('private','g')",
		"INSERT INTO members(project_id,email,subject,role) VALUES('allowed','a@test','collab','reader')",
		"INSERT INTO documents(id,project_id,name,format,mode,source_file,status,created) VALUES('old','allowed','Accessible','txt','translation','','ready',1),('new','private','Private','txt','translation','','ready',2)",
	} {
		if _, err = db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	blocks := []block{{ID: "b0", Source: "\n\n", Status: "protected"}, {ID: "b1", Source: "Close the valve.", Target: "Feche a válvula.", Status: "draft"}}
	raw, _ := json.Marshal(blocks)
	if _, err = db.Exec("UPDATE documents SET blocks=?", string(raw)); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "/", nil)
	r.SetPathValue("glossary", "g")
	r.SetPathValue("term", "t")
	w := httptest.NewRecorder()
	s.termExample(w, r, principal{Subject: "collab", Email: "a@test"})
	var ex struct {
		Document string
		Number   int
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &ex) != nil || ex.Document != "Accessible" || ex.Number != 1 {
		t.Fatal(w.Body.String())
	}
}

func TestCombinedImportIsDurableBeforeTheEditorOpens(t *testing.T) {
	dir := t.TempDir()
	db, err := openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db, dataDir: dir}
	if _, err = db.Exec("INSERT INTO projects(id,name,kind,source_lang,target_lang,model,created) VALUES('p','Atlas','general','en','pt','old',1); INSERT INTO config VALUES('omlx_base_url','https://fixture.invalid/v1'),('omlx_api_key','fixture'),('default_model','test-model'),('thinking','off'),('review_thinking','off')"); err != nil {
		t.Fatal(err)
	}
	for _, sample := range []struct{ mode, start, expected string }{{"translation", "true", "translate"}, {"review", "true", "review"}, {"translation", "false", ""}} {
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		for key, val := range map[string]string{"source_text": "Hello", "target_text": "Olá", "mode": sample.mode, "format": "txt", "start": sample.start, "enable_thinking": "true"} {
			if err = form.WriteField(key, val); err != nil {
				t.Fatal(err)
			}
		}
		if err = form.Close(); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/api/projects/p/documents", &body)
		r.Header.Set("Content-Type", form.FormDataContentType())
		r.SetPathValue("project", "p")
		w := httptest.NewRecorder()
		s.createDocument(w, r, principal{Owner: true})
		var d struct{ ID string }
		if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &d) != nil {
			t.Fatalf("import: %d %s", w.Code, w.Body.String())
		}
		var n int
		if err = db.QueryRow("SELECT count(*) FROM jobs WHERE document_id=? AND kind='import' AND status='queued'", d.ID).Scan(&n); err != nil || n != 1 {
			t.Fatal("missing import job", err)
		}
		if sample.expected == "" {
			if err = db.QueryRow("SELECT count(*) FROM jobs WHERE document_id=?", d.ID).Scan(&n); err != nil || n != 1 {
				t.Fatal("unexpected automatic job", err)
			}
			continue
		}
		var kind, model, options string
		err = db.QueryRow("SELECT kind,model,options FROM jobs WHERE document_id=? AND status='waiting_import'", d.ID).Scan(&kind, &model, &options)
		var opts jobOptions
		if err != nil || kind != sample.expected || model != "test-model" || json.Unmarshal([]byte(options), &opts) != nil || opts.Thinking == nil || *opts.Thinking {
			t.Fatalf("follow-up %s %s %s %v", kind, model, options, err)
		}
	}
}

func TestScopedJobsUseTheEditorOutlineAndKeepExportsDocumentWide(t *testing.T) {
	db, err := openDB(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db}
	owner := principal{Owner: true}
	for _, q := range []string{
		"INSERT INTO projects(id,name,kind,source_lang,target_lang,model,created) VALUES('p','Livro','general','en','pt','old',1); INSERT INTO config VALUES('omlx_base_url','https://fixture.invalid/v1'),('omlx_api_key','fixture'),('default_model','test'),('thinking','on'),('review_thinking','off')",
		"INSERT INTO documents(id,project_id,name,format,mode,source_file,status,created) VALUES('d','p','Livro','md','translation','','ready',1)",
	} {
		if _, err = db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	blocks := []block{
		{ID: "intro", Source: "Preamble"},
		{ID: "chapter", Source: "  ## Accounts", Target: "Contas", Meta: map[string]any{"prefix": "  ## "}},
		{ID: "code", Source: "code", Meta: map[string]any{"kind": "code"}},
		{ID: "body", Source: "User", Target: "Utilizador", Status: "approved"},
		{ID: "end", Source: "Afterword", Meta: map[string]any{"heading": true}},
	}
	raw, _ := json.Marshal(blocks)
	if _, err = db.Exec("UPDATE documents SET blocks=? WHERE id='d'", string(raw)); err != nil {
		t.Fatal(err)
	}
	call := func(handler func(http.ResponseWriter, *http.Request, principal), method, body string, want int) []byte {
		t.Helper()
		r := httptest.NewRequest(method, "/", strings.NewReader(body))
		r.SetPathValue("document", "d")
		w := httptest.NewRecorder()
		handler(w, r, owner)
		if w.Code != want {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	var d document
	if err = json.Unmarshal(call(s.getDocument, "GET", "", 200), &d); err != nil || len(d.Sections) != 3 {
		t.Fatalf("outline: %+v %v", d.Sections, err)
	}
	chapter := d.Sections[1]
	if chapter != (documentSection{ID: "chapter", LastID: "body", Title: "Accounts", Index: 1, End: 3}) {
		t.Fatal(chapter)
	}
	for _, body := range []string{
		`{"kind":"review","section_id":"code"}`, `{"kind":"translate","section_id":"body"}`,
		`{"kind":"review","range":{"first_id":"body","last_id":"chapter"}}`,
		`{"kind":"review","range":{"first_id":"code","last_id":"body"}}`,
		`{"kind":"translate","section_id":"chapter","range":{"first_id":"chapter","last_id":"body"}}`,
		`{"kind":"export","format":"txt","section_id":"chapter"}`,
	} {
		call(s.createJob, "POST", body, 400)
	}
	call(s.createJob, "POST", `{"kind":"review"}`, 409)
	call(s.createJob, "POST", `{"kind":"export","format":"txt"}`, 409)
	call(s.createJob, "POST", `{"kind":"review","section_id":"end"}`, 409)
	call(s.createJob, "POST", `{"kind":"review","section_id":"chapter","enable_thinking":false}`, 201)
	call(s.createJob, "POST", `{"kind":"review","section_id":"chapter"}`, 409)
	call(s.createJob, "POST", `{"kind":"translate","range":{"first_id":"intro","last_id":"intro"},"enable_thinking":true,"missing_only":true}`, 201)
	var jobs []job
	if err = json.Unmarshal(call(s.listJobs, "GET", "", 200), &jobs); err != nil || len(jobs) != 2 {
		t.Fatalf("jobs %+v %v", jobs, err)
	}
	if jobs[0].Section != "Segmento 1" || jobs[0].Thinking == nil || !*jobs[0].Thinking ||
		jobs[1].Section != "Accounts" || jobs[1].Thinking == nil || *jobs[1].Thinking || jobs[1].Total != 1 {
		t.Fatal(jobs)
	}
	// The API can show a live excerpt without returning the full job snapshot.
	if _, err = db.Exec("UPDATE jobs SET status='running' WHERE id=?", jobs[0].ID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO job_activity(job_id,section_title,started,segment,phase,preview) VALUES(?,'Segmento 1',1,1,'generating','Prévia')", jobs[0].ID); err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(call(s.listJobs, "GET", "", 200), &jobs); err != nil || jobs[0].Preview != "Prévia" || jobs[0].Segment != 1 {
		t.Fatal(jobs, err)
	}
	if _, err = db.Exec("UPDATE jobs SET status='cancelled' WHERE id=?", jobs[0].ID); err != nil {
		t.Fatal(err)
	}
	jobs = nil
	if err = json.Unmarshal(call(s.listJobs, "GET", "", 200), &jobs); err != nil || jobs[0].Preview != "" {
		t.Fatal(jobs, err)
	}
}

func TestOutlineOfPlainTextUsesEditableSegmentNumbers(t *testing.T) {
	var blocks []block
	for i := 1; i <= 21; i++ {
		blocks = append(blocks, block{ID: fmt.Sprint(i), Source: "text"}, block{Source: "\n"})
	}
	segments, sections := documentOutline(blocks)
	if len(segments) != 21 || len(sections) != 2 || sections[0].LastID != "20" || sections[1].ID != "21" || sections[0].Title != "Segmentos 1–20" {
		t.Fatalf("%+v", sections)
	}
}
