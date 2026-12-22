package app

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

const oldData = `
INSERT INTO projects(id,name,kind,source_lang,target_lang,created) VALUES('p','Livro','general','en','pt-PT',1),('q','Outro','general','en','fr',2);
INSERT INTO members VALUES('p','e@example.test','e','editor'),('p','r@example.test','r','reader');
INSERT INTO memories VALUES('project-p','Livro','owner',1),('shared','Partilhada','owner',1),('private','Privada','owner',1);
INSERT INTO project_memories VALUES('p','project-p'),('p','shared'),('q','shared'),('q','private');
INSERT INTO memory_entries VALUES('entry','project-p','en','pt-PT','hash','One','Um','d',1);
INSERT INTO documents(id,project_id,name,mode,format,status,source_file,created,blocks) VALUES
('d','p','Livro','translation','txt','ready','',1,'[
{"id":"a","source":"One","target":"Um","status":"approved"},
{"id":"b","source":"Send 42 items to {name}.","target":"Enviar 43 artigos.","status":"draft","qa":[{"type":"number","message":"old","dismissed":true,"reason":"Exemplo"}]},
{"id":"c","source":"Open {file} after 5 minutes.","target":"Abrir {file} após 5 minutos.","status":"suggested","suggestion":{"proposed":"Abrir após 50 minutos."}}]'),
('trash','p','Antigo','translation','txt','ready','',1,'[{"id":"a","source":"One","target":"Un","status":"edited"}]');
INSERT INTO jobs(id,project_id,document_id,kind,status,model,options,created,updated) VALUES
('j','p','d','translate','failed','mock','{"project":{"source_lang":"en","target_lang":"pt-PT"}}',1,1),
('old','p','trash','translate','done','mock','{"project":{"source_lang":"en","target_lang":"fr"}}',1,1);
INSERT INTO changes VALUES(1,'d','a','owner','approve','','Um',1);
INSERT INTO trash VALUES('document','trash','Antigo','p','owner',2);
INSERT INTO trash_contents VALUES('document','trash','document','trash');
`

func legacyCopy(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dir, "scribe.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = bootstrap(db); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "files", "old", "Livro_pt-PT.txt")
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, []byte("Um"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(oldData); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO exports VALUES('export','d','txt',?,1)", path); err != nil {
		t.Fatal(err)
	}
	return dir
}

func deliveryServer(t *testing.T) *server {
	t.Helper()
	dir := legacyCopy(t)
	db, err := openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return &server{db: db, dataDir: dir}
}

func editorialRequest(h func(http.ResponseWriter, *http.Request, principal), blockID, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("PATCH", "/", strings.NewReader(body))
	r.SetPathValue("project", "p")
	r.SetPathValue("document", "d")
	r.SetPathValue("block", blockID)
	w := httptest.NewRecorder()
	h(w, r, principal{Owner: true, Subject: "owner"})
	return w
}

func TestDeliveryGuards(t *testing.T) {
	for _, test := range []struct{ name, id, body string }{
		{"approval", "b", `{"action":"approve","target":"Enviar 43 artigos."}`},
		{"pair", "", `{"name":"Livro","kind":"general","source_lang":"en","target_lang":"fr"}`},
		{"proposal", "c", `{"action":"apply_suggestion"}`},
		{"final", "", `{"kind":"export","format":"txt","delivery":"final"}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			s := deliveryServer(t)
			handler := s.updateBlock
			if test.name == "pair" {
				handler = s.updateProject
			}
			if test.name == "final" {
				handler = s.createJob
			}
			w := editorialRequest(handler, test.id, test.body)
			if w.Code != 409 {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestDocumentReadCost(t *testing.T) {
	if os.Getenv("SCRIBE_BENCH") != "1" {
		t.Skip("SCRIBE_BENCH=1")
	}
	for _, n := range []int{100, 500, 1000, 2000} {
		s := deliveryServer(t)
		var blocks []block
		for i := range n {
			if i > 0 {
				blocks = append(blocks, block{ID: fmt.Sprint("s", i), Source: "\n\n", Target: "\n\n", Status: "protected"})
			}
			blocks = append(blocks, block{ID: fmt.Sprint(i), Source: "The blue door is closed.", Target: "A porta azul está fechada.", Status: "draft"})
		}
		raw, _ := json.Marshal(blocks)
		if _, err := s.db.Exec("UPDATE documents SET blocks=? WHERE id='d'", string(raw)); err != nil {
			t.Fatal(err)
		}
		var times []time.Duration
		for range 31 {
			start := time.Now()
			w := editorialRequest(s.listDocuments, "", "")
			times = append(times, time.Since(start))
			if w.Code != 200 {
				t.Fatal(w.Body.String())
			}
		}
		slices.Sort(times)
		first := editorialRequest(s.getDocument, "", "")
		r := httptest.NewRequest("GET", "/", nil)
		r.SetPathValue("document", "d")
		r.Header.Set("If-None-Match", first.Header().Get("ETag"))
		w := httptest.NewRecorder()
		s.getDocument(w, r, principal{Owner: true})
		if w.Code != 304 || w.Body.Len() != 0 {
			t.Fatal(w.Code)
		}
		t.Log(n, times[len(times)/2], w.Body.Len(), "bytes unchanged")
	}
}

func TestUpgradeAndRestore(t *testing.T) {
	dir := legacyCopy(t)
	path := filepath.Join(dir, "scribe.db")
	backup, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// An interrupted upgrade must roll back even its first schema change.
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("CREATE TRIGGER stop_upgrade BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT,'interrupted'); END"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if failed, err := openDB(dir); err == nil {
		failed.Close()
		t.Fatal("interrupted migration succeeded")
	}
	db, err = sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	var count int
	if err = db.QueryRow("SELECT count(*) FROM pragma_table_info('documents') WHERE name='revision'").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	db.Close()
	restored := t.TempDir()
	if err = os.WriteFile(filepath.Join(restored, "scribe.db"), backup, 0600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		db, err = openDB(restored)
		if err != nil {
			t.Fatal(err)
		}
		for _, query := range []string{
			"SELECT count(*) FROM live_documents WHERE source_lang='en' AND target_lang='pt-PT' AND pair_reason='' AND json_extract(blocks,'$[0].status')='approved'",
			"SELECT count(*) FROM documents WHERE id='trash' AND pair_reason<>'' AND json_extract(blocks,'$[0].target')='Un'",
			"SELECT count(*) FROM members WHERE role='reader'",
			"SELECT count(*) FROM changes WHERE actor='owner'",
			"SELECT count(*) FROM live_entries WHERE id='entry'",
			"SELECT count(*) FROM jobs WHERE id='j' AND status='failed'",
		} {
			if err = db.QueryRow(query).Scan(&count); err != nil || count != 1 {
				t.Fatal(query, count, err)
			}
		}
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/", nil)
		r.SetPathValue("export", "export")
		(&server{db: db, dataDir: dir}).downloadExport(w, r, principal{Owner: true})
		if w.Code != 200 || w.Body.String() != "Um" || !strings.Contains(w.Header().Get("Content-Disposition"), "Livro_pt-PT.txt") {
			t.Fatal(w)
		}
		db.Close()
	}
}

func TestEditVersionAndDismissal(t *testing.T) {
	s := deliveryServer(t)
	call := func(body string, status int) string {
		t.Helper()
		w := editorialRequest(s.updateBlock, "b", body)
		if w.Code != status {
			t.Fatalf("%d: %s", w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	call(`{"action":"edit","target":"Enviar 43 artigos a {name}.","base_version":0}`, 200)
	call(`{"action":"approve","target":"Enviar 43 artigos a {name}.","base_version":1}`, 409)
	call(`{"action":"dismiss_qa","qa_index":0,"reason":"Conversão aceite","base_version":1}`, 200)
	call(`{"action":"approve","target":"Enviar 43 artigos a {name}.","base_version":1}`, 200)
	call(`{"action":"edit","target":"Enviar 43 artigos.","base_version":1}`, 200)
	call(`{"action":"dismiss_qa","qa_index":1,"reason":"Não","base_version":2}`, 409)
	call(`{"action":"edit","target":"Texto antigo","base_version":0}`, 409)
}

func TestQueuedExport(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec(`UPDATE documents SET blocks='[{"id":"a","source":"One","target":"Um","status":"approved"}]' WHERE id='d'`); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NOX_SCRIBE_DATA_DIR", s.dataDir)
	for i, delivery := range []string{"", "final", "final"} {
		w := editorialRequest(s.createJob, "", fmt.Sprintf(`{"kind":"export","format":"txt","delivery":%q}`, delivery))
		if w.Code != 201 {
			t.Fatal(w.Body.String())
		}
		if i == 2 {
			w = editorialRequest(s.updateBlock, "a", `{"action":"edit","target":"Outro"}`)
			if w.Code != 200 {
				t.Fatal(w.Body.String())
			}
		}
		runWorkerOnce(t)
		var status, message string
		if err := s.db.QueryRow("SELECT status,error FROM jobs ORDER BY rowid DESC LIMIT 1").Scan(&status, &message); err != nil {
			t.Fatal(err)
		}
		if i == 2 {
			if status != "failed" || !strings.Contains(message, "409") {
				t.Fatal(status, message)
			}
			break
		}
		var path string
		if err := s.db.QueryRow("SELECT path FROM exports ORDER BY rowid DESC LIMIT 1").Scan(&path); err != nil || status != "done" || strings.Contains(path, "_rascunho") != (i == 0) {
			t.Fatal(path, status, message, err)
		}
	}
}

func TestConfirmLegacyPair(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec("INSERT INTO config VALUES('omlx_base_url','https://fixture.invalid/v1'),('omlx_api_key','fixture'),('default_model','selected'); DELETE FROM trash WHERE id='trash'"); err != nil {
		t.Fatal(err)
	}
	var revision int
	if err := s.db.QueryRow("SELECT revision FROM live_documents WHERE id='trash'").Scan(&revision); err != nil {
		t.Fatal(err)
	}
	call := func(handler func(http.ResponseWriter, *http.Request, principal), subject, body string, want int) {
		t.Helper()
		r := httptest.NewRequest("POST", "/", strings.NewReader(body))
		r.SetPathValue("document", "trash")
		w := httptest.NewRecorder()
		handler(w, r, principal{Subject: subject, Email: subject + "@example.test"})
		if w.Code != want {
			t.Fatalf("status %d %s", w.Code, w.Body.String())
		}
	}
	call(s.createJob, "e", `{"kind":"review","model":"test"}`, 409)
	confirm := fmt.Sprintf(`{"source_lang":"en","target_lang":"fr","revision":%d}`, revision)
	call(s.confirmLanguages, "r", confirm, 403)
	call(s.confirmLanguages, "e", confirm, 204)
	call(s.confirmLanguages, "e", confirm, 409)
	call(s.createJob, "e", `{"kind":"review","model":"test"}`, 201)
	tx, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	seg, err := readExcerptSegment(tx, "trash", "a")
	if err != nil || seg.targetLang != "fr" || seg.target != "Un" {
		t.Fatal(seg, err)
	}
}

func TestDeliveryDecisions(t *testing.T) {
	s := deliveryServer(t)
	t.Setenv("NOX_SCRIBE_DATA_DIR", s.dataDir)
	if _, err := s.db.Exec(`UPDATE documents SET blocks=json_remove(blocks,'$[2]') WHERE id='d'`); err != nil {
		t.Fatal(err)
	}
	patch := func(body string, status int) string {
		t.Helper()
		w := editorialRequest(s.updateBlock, "b", body)
		if w.Code != status {
			t.Fatal(w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	export := func(kind string, filename string) {
		t.Helper()
		w := editorialRequest(s.createJob, "", fmt.Sprintf(`{"kind":"export","delivery":%q,"format":"txt"}`, kind))
		if w.Code != 201 {
			t.Fatal(w.Code, w.Body.String())
		}
		runWorkerOnce(t)
		var path, summary string
		if err := s.db.QueryRow("SELECT path,summary FROM exports ORDER BY rowid DESC LIMIT 1").Scan(&path, &summary); err != nil || filepath.Base(path) != filename {
			t.Fatal(path, summary, err)
		}
		if !strings.Contains(summary, `"reviewed": 0`) {
			t.Fatal(summary)
		}
		if kind == "final" && (!strings.Contains(summary, "Conversão aceite") || !strings.Contains(summary, `"approved": 2`)) {
			t.Fatal(summary)
		}
	}
	patch(`{"action":"edit","target":"Enviar 43 artigos."}`, 200)
	reasons := patch(`{"action":"approve","target":"Enviar 43 artigos."}`, 409)
	if !strings.Contains(reasons, `"code":"placeholder"`) || !strings.Contains(reasons, `"code":"number"`) {
		t.Fatal(reasons)
	}
	export("draft", "Livro_pt-PT_rascunho.txt")
	patch(`{"action":"edit","target":"Enviar 43 artigos a {name}."}`, 200)
	patch(`{"action":"dismiss_qa","qa_index":0,"reason":" "}`, 400)
	patch(`{"action":"dismiss_qa","qa_index":0,"reason":"Conversão aceite"}`, 200)
	patch(`{"action":"approve","target":"Enviar 43 artigos a {name}."}`, 200)
	export("final", "Livro_pt-PT.txt")
	if _, err := s.db.Exec(`UPDATE documents SET blocks=json_set(blocks,'$[1].status','suggested','$[1].suggestion',json('{"proposed":"Enviar 42 artigos a {name}."}')) WHERE id='d'`); err != nil {
		t.Fatal(err)
	}
	applied := patch(`{"action":"accept_suggestion"}`, 200)
	if !strings.Contains(applied, `"status":"edited"`) || strings.Contains(applied, `"type":"number"`) {
		t.Fatal(applied)
	}
}

func TestLegacyImplicitApproval(t *testing.T) {
	dir := legacyCopy(t)
	db, err := sql.Open("sqlite", filepath.Join(dir, "scribe.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("UPDATE changes SET action='accept_suggestion' WHERE id=1"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	db, err = openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var status string
	if err = db.QueryRow("SELECT json_extract(blocks,'$[0].status') FROM documents WHERE id='d'").Scan(&status); err != nil || status == "approved" {
		t.Fatal(status, err)
	}
}

func TestInvalidMarkupBlocksDelivery(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec("UPDATE documents SET format='docx' WHERE id='d'"); err != nil {
		t.Fatal(err)
	}
	w := editorialRequest(s.updateBlock, "a", `{"action":"approve","target":"<b>Um"}`)
	if w.Code != 409 {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestConfirmExternalPairs(t *testing.T) {
	s := deliveryServer(t)
	t.Setenv("NOX_SCRIBE_DATA_DIR", s.dataDir)
	src, dst := filepath.Join(s.dataDir, "a.txt"), filepath.Join(s.dataDir, "b.txt")
	for path, value := range map[string]string{src: "One.\n\nTwo.", dst: "Dois.\r\n\r\nUm."} {
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.db.Exec("UPDATE documents SET status='importing',mode='review',source_file=?,target_file=? WHERE id='d'", src, dst); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec("INSERT INTO jobs(id,document_id,project_id,kind,status,created,updated) VALUES('import','d','p','import','queued',2,2)"); err != nil {
		t.Fatal(err)
	}
	runWorkerOnce(t)
	var revision int
	var status string
	if err := s.db.QueryRow("SELECT status,revision FROM documents WHERE id='d'").Scan(&status, &revision); err != nil || status != "needs_confirmation" {
		t.Fatal(status, err)
	}
	saved := editorialRequest(s.confirmDocument, "", fmt.Sprintf(`{"revision":%d,"pairs":[-1,1],"pending":true}`, revision))
	if saved.Code != 204 {
		t.Fatal(saved.Code, saved.Body.String())
	}
	var reloaded document
	if err := json.Unmarshal(editorialRequest(s.getDocument, "", "").Body.Bytes(), &reloaded); err != nil || reloaded.Status != "needs_confirmation" || reloaded.Revision <= int64(revision) {
		t.Fatal(err, reloaded)
	}
	for i, want := range []float64{-1, 1} {
		if reloaded.Blocks[2*i].Meta.(map[string]any)["pair_index"] != want {
			t.Fatal(reloaded.Blocks)
		}
	}
	revision = int(reloaded.Revision)
	if w := editorialRequest(s.createJob, "", `{"kind":"review","model":"test"}`); w.Code != 409 {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, pairs := range []string{"[]", "[0,0]", "[1,0]"} {
		w := editorialRequest(s.confirmDocument, "", fmt.Sprintf(`{"revision":%d,"pairs":%s}`, revision, pairs))
		if pairs == "[1,0]" && w.Code != 204 || pairs != "[1,0]" && w.Code != 409 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	var doc document
	if err := json.Unmarshal(editorialRequest(s.getDocument, "", "").Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	if doc.Blocks[0].Source != "Two." || doc.Blocks[0].Target != "Dois." || doc.Blocks[2].Source != "One." {
		t.Fatal(doc.Blocks)
	}
	if w := editorialRequest(s.createJob, "", `{"kind":"export","format":"txt"}`); w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	runWorkerOnce(t)
	var path string
	if err := s.db.QueryRow("SELECT path FROM exports ORDER BY rowid DESC LIMIT 1").Scan(&path); err != nil {
		t.Fatal(err)
	}
	if raw, err := os.ReadFile(path); err != nil || string(raw) != "Dois.\r\n\r\nUm." {
		t.Fatal(string(raw), err)
	}
}

func TestSharedChecks(t *testing.T) {
	raw, err := os.ReadFile("testdata/checks.json")
	if err != nil {
		t.Fatal(err)
	}
	var checks [][]string
	if err = json.Unmarshal(raw, &checks); err != nil {
		t.Fatal(err)
	}
	for _, row := range checks {
		var terms []termRule
		if len(row) > 3 {
			choices, _ := json.Marshal(row[6:])
			terms = []termRule{{src: row[3], dst: row[4], raw: string(choices), mode: row[5]}}
		}
		issues := checkText(row[0], row[1], "txt", terms)
		if row[2] == "" && len(issues) > 0 || row[2] != "" && !slices.ContainsFunc(issues, func(q map[string]any) bool { return q["type"] == row[2] }) {
			t.Errorf("%v: %v", row, issues)
		}
	}
}

func TestLiveChecksAndRepetitions(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec(`UPDATE documents SET blocks='[{"id":"a","source":"Save file","target":"Guardar arquivo","status":"edited"},{"id":"b","source":"Save file","target":"Guardar ficheiro","status":"edited"}]' WHERE id='d'`); err != nil {
		t.Fatal(err)
	}
	first := editorialRequest(s.getDocument, "", "")
	if _, err := s.db.Exec(`INSERT INTO glossaries VALUES('g','Terms','owner',1);
 INSERT INTO project_glossaries VALUES('p','g');
 INSERT INTO glossary_terms(id,glossary_id,source,target,alternatives,mode) VALUES('term','g','file','ficheiro','[]','mandatory');`); err != nil {
		t.Fatal(err)
	}
	second := editorialRequest(s.getDocument, "", "")
	var doc document
	if err := json.Unmarshal(second.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	if first.Header().Get("ETag") == second.Header().Get("ETag") || doc.Blocks[0].QA == nil || !strings.Contains(second.Body.String(), `"divergences":[["a","b"]]`) {
		t.Fatal(second.Body.String())
	}
	if w := editorialRequest(s.updateBlock, "a", `{"action":"dismiss_qa","qa_index":0,"reason":"Nome do menu"}`); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if _, err := s.db.Exec("UPDATE glossary_terms SET target='documento' WHERE id='term'"); err != nil {
		t.Fatal(err)
	}
	if w := editorialRequest(s.updateBlock, "a", `{"action":"approve","target":"Guardar arquivo"}`); w.Code != 409 {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestMigratedResumeAndUndo(t *testing.T) {
	dir := legacyCopy(t)
	db, err := sql.Open("sqlite", filepath.Join(dir, "scribe.db"))
	if err != nil {
		t.Fatal(err)
	}
	// Resume after the last translated segment was committed but before job completion.
	if _, err = db.Exec(`
 UPDATE jobs SET progress=1,total=1,options='{"project":{"source_lang":"en","target_lang":"pt-PT"},"terms":[],"blocks":[{"id":"b","source":"Send 42 items to {name}.","target":"","status":"pending"}],"undo_version":1}' WHERE id='j';
 INSERT INTO changes VALUES(2,'d','b','model:mock','ai_translate','','Enviar 43 artigos.',2);
 INSERT INTO job_effects SELECT 'j','b','{"target":"","status":"pending"}',json_extract(blocks,'$[1]'),2,0 FROM documents WHERE id='d';`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	db, err = openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db, dataDir: dir}
	call := func(h func(http.ResponseWriter, *http.Request, principal), method, body string, want int) []byte {
		t.Helper()
		r := httptest.NewRequest(method, "/", strings.NewReader(body))
		r.SetPathValue("document", "d")
		r.SetPathValue("job", "j")
		w := httptest.NewRecorder()
		h(w, r, principal{Owner: true, Subject: "owner"})
		if w.Code != want {
			t.Fatal(w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	call(s.resumeJob, "POST", "", 204)
	t.Setenv("NOX_SCRIBE_DATA_DIR", dir)
	t.Setenv("OMLX_BASE_URL", "http://127.0.0.1:1/v1")
	t.Setenv("OMLX_API_KEY", "")
	runWorkerOnce(t)
	var status string
	if err = db.QueryRow("SELECT status FROM jobs WHERE id='j'").Scan(&status); err != nil || status != "done" {
		t.Fatal(status, err)
	}
	var preview undoPreview
	if err = json.Unmarshal(call(s.undoTask, "GET", "", 200), &preview); err != nil || preview.Available != 1 {
		t.Fatal(preview, err)
	}
	call(s.undoTask, "POST", fmt.Sprintf(`{"token":%q}`, preview.Token), 200)
	var version int
	if err = db.QueryRow("SELECT json_extract(blocks,'$[1].version'),json_extract(blocks,'$[1].target') FROM documents WHERE id='d'").Scan(&version, &status); err != nil || version != 1 || status != "" {
		t.Fatal(version, status, err)
	}
}

func TestMatchingQualityContracts(t *testing.T) {
	script := `import json,sys
from scribe_worker import qa
out=[]
for source,target,_,*rule in json.load(sys.stdin):
    terms=[] if not rule else [dict(source=rule[0],target=rule[1],mode=rule[2],alternatives=rule[3:])]
    out.append(qa(source,target,terms))
print(json.dumps(out,ensure_ascii=False))`
	raw, err := os.ReadFile("testdata/checks.json")
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), "python3", "-B", "-c", script)
	cmd.Dir = "../../worker"
	cmd.Stdin = bytes.NewReader(raw)
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatal(string(output), err)
	}
	var rows [][]string
	var results [][]map[string]any
	if json.Unmarshal(raw, &rows) != nil || json.Unmarshal(output, &results) != nil || len(rows) != len(results) {
		t.Fatal(string(output))
	}
	for i, row := range rows {
		var terms []termRule
		if len(row) > 3 {
			choices, _ := json.Marshal(row[6:])
			terms = []termRule{{src: row[3], dst: row[4], raw: string(choices), mode: row[5]}}
		}
		issues := checkText(row[0], row[1], "txt", terms)
		if !reflect.DeepEqual(issues, results[i]) {
			t.Errorf("%v: Go %v, Python %v", row, issues, results[i])
		}
	}
}

func TestMarkdownLayoutSurvivesEditsAndUndo(t *testing.T) {
	s := deliveryServer(t)
	t.Setenv("NOX_SCRIBE_DATA_DIR", s.dataDir)
	src := filepath.Join(s.dataDir, "list.md")
	if err := os.WriteFile(src, []byte("- Open\n- Save"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec("UPDATE documents SET status='importing',format='md',source_file=? WHERE id='d'", src); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec("INSERT INTO jobs(id,document_id,project_id,kind,status,created,updated) VALUES('import','d','p','import','queued',2,2)"); err != nil {
		t.Fatal(err)
	}
	runWorkerOnce(t)
	if _, err := s.db.Exec(`
 UPDATE documents SET blocks=json_set(blocks,'$[1].target','Abre','$[1].status','suggested','$[1].suggestion',json('{"proposed":"Abrir"}'),'$[3].target','Guardar','$[3].status','draft') WHERE id='d';
 INSERT INTO jobs(id,document_id,project_id,kind,status,created,updated,progress,options) VALUES('review','d','p','review','done',3,3,2,'{"undo_version":1}');
 INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES('d','b3','model:m','ai_review','Guardar','Guardar',3);
 INSERT INTO job_effects SELECT 'review','b3','{"target":"Guardar","status":"edited"}',json_extract(blocks,'$[3]'),last_insert_rowid(),0 FROM documents WHERE id='d';`); err != nil {
		t.Fatal(err)
	}
	check := func() {
		t.Helper()
		if w := editorialRequest(s.createJob, "", `{"kind":"export","format":"md"}`); w.Code != 201 {
			t.Fatal(w.Body.String())
		}
		runWorkerOnce(t)
		var path string
		if err := s.db.QueryRow("SELECT path FROM exports ORDER BY rowid DESC LIMIT 1").Scan(&path); err != nil {
			t.Fatal(err)
		}
		if raw, err := os.ReadFile(path); err != nil || string(raw) != "- Abrir\n- Guardar" {
			t.Fatal(string(raw), err)
		}
	}
	for _, body := range []string{`{"action":"apply_suggestion"}`, `{"action":"edit","target":"Abre"}`, `{"action":"edit","target":"Abrir"}`} {
		if w := editorialRequest(s.updateBlock, "b1", body); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		if !strings.Contains(body, "Abre") {
			check()
		}
	}
	var preview undoPreview
	for _, method := range []string{"GET", "POST"} {
		r := httptest.NewRequest(method, "/", strings.NewReader(fmt.Sprintf(`{"token":"%s"}`, preview.Token)))
		r.SetPathValue("document", "d")
		r.SetPathValue("job", "review")
		w := httptest.NewRecorder()
		s.undoTask(w, r, principal{Owner: true, Subject: "owner"})
		if method == "GET" {
			if err := json.Unmarshal(w.Body.Bytes(), &preview); err != nil || preview.Available != 1 {
				t.Fatal(preview, err)
			}
		}
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	check()
}

func TestProposalCannotSurviveTextRoundTrip(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec(`UPDATE documents SET blocks=json_set(blocks,'$[2].suggestion.proposed','Depois de 5 minutos, abrir {file}.') WHERE id='d'`); err != nil {
		t.Fatal(err)
	}
	for i, target := range []string{"Rascunho", "Abrir {file} após 5 minutos."} {
		w := editorialRequest(s.updateBlock, "c", fmt.Sprintf(`{"action":"edit","target":%q,"base_version":%d}`, target, i))
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	if w := editorialRequest(s.updateBlock, "c", `{"action":"apply_suggestion","base_version":2}`); w.Code != 409 {
		t.Fatalf("stale suggestion applied: %s", w.Body.String())
	}
}

func TestUpgradeVersionOneResources(t *testing.T) {
	dir := legacyCopy(t)
	db, err := sql.Open("sqlite", filepath.Join(dir, "scribe.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(deliverySchema + `
 INSERT INTO glossaries VALUES('g','Terms','owner',1),('multi','Multi','owner',1);
 INSERT INTO project_glossaries VALUES('p','g'),('p','multi'),('q','multi');
 INSERT INTO glossary_terms VALUES('t','g','file','ficheiro','[]','translate'),('u','multi','page','página','[]','translate');
 PRAGMA user_version=1;`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	db, err = openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, q := range []string{"SELECT count(*) FROM glossary_terms WHERE source_lang='en' AND target_lang='pt-PT' AND mode='translate' AND id='t'", "SELECT count(*) FROM project_rules WHERE project_id='p' AND ambiguous AND id='u'", "SELECT count(*) FROM memory_entries WHERE id='entry' AND NOT EXISTS(SELECT 1 FROM memory_validations)"} {
		var got int
		if err = db.QueryRow(q).Scan(&got); err != nil || got != 1 {
			t.Fatal(q, got, err)
		}
	}
}
