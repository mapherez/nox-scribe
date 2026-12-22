package app

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// The simulated server alone holds the imperfect answers. Neither the
// application nor the translation prompt receives the reference document.
func TestLighthouseRoundTrip(t *testing.T) {
	s := deliveryServer(t)
	read := func(name string) string {
		data, err := os.ReadFile(filepath.Join("../../Docs/amostras", name))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	original := read("original-en.txt")
	source := strings.Split(strings.TrimSpace(original), "\n\n")
	translations := strings.Split(strings.TrimSpace(read("revisao-pt-PT.txt")), "\n\n")
	fixes := map[int][2]string{2: {"enferrujado", "enferrujada"}, 3: {"tinha", "não tinha"}, 4: {"têm de", "podem"}, 6: {"24", "42"}, 7: {"5 °C", "−5 °C"}, 8: {"10 g", "10 kg"}, 10: {"código.", "código a {name}."}, 11: {"um mapa", "um mapa e uma viagem de regresso"}, 12: {"sábados e domingos", "sábados"}, 14: {"arquivo", "ficheiro"}}
	expected := append([]string(nil), translations...)
	for i, pair := range fixes {
		expected[i-1] = strings.Replace(expected[i-1], pair[0], pair[1], 1)
	}
	if _, err := s.db.Exec(`UPDATE projects SET model='legacy',review_model='legacy-review',context='Usar português europeu contemporâneo. Nas instruções ao leitor, usar tu. Manter as variáveis entre chavetas. As frases pertencem a uma visita a um farol.' WHERE id='p';
 INSERT INTO glossaries VALUES('g','Terms','owner',1);
 INSERT INTO project_glossaries VALUES('p','g');
 INSERT INTO glossary_terms(id,glossary_id,source,target,mode,source_lang,target_lang) VALUES('t','g','file','ficheiro','mandatory','en','pt-PT');`); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("wrong key")
		}
		if r.URL.Path == "/v1/models" {
			w.Write([]byte(`{"data":[{"id":"translator"},{"id":"reviewer"}]}`))
			return
		}
		var body struct {
			Model    string
			Messages []struct{ Content string }
		}
		var input struct{ Text, Source, Translation string }
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Messages) != 2 || json.Unmarshal([]byte(body.Messages[1].Content), &input) != nil {
			t.Error("invalid model request")
			w.WriteHeader(400)
			return
		}
		pos := int(calls.Add(1)) - 1
		i := pos % 16
		content := translations[i]
		if pos < 16 {
			if body.Model != "translator" || input.Text != source[i] || input.Translation != "" || strings.Contains(body.Messages[1].Content, translations[i]) {
				t.Errorf("unexpected translation %d", i+1)
			}
		} else {
			if body.Model != "reviewer" || input.Source != source[i] || input.Translation != translations[i] {
				t.Errorf("unexpected review %d", i+1)
			}
			content = `{"result":"no_issues"}`
			if fix, ok := fixes[i+1]; ok {
				result, _ := json.Marshal(map[string]any{"result": "issues", "issues": []map[string]string{{"source_span": source[i], "before": fix[0], "after": fix[1], "category": "accuracy", "severity": "major", "explanation": "A tradução altera o sentido."}}})
				content = string(result)
			}
		}
		writeJSON(w, 200, map[string]any{"choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]string{"content": content}}}})
	}))
	defer mock.Close()
	t.Setenv("NOX_SCRIBE_DATA_DIR", s.dataDir)
	if w := editorialRequest(s.setWorkspaceSettings, "", `{"base_url":"`+mock.URL+`/v1/","api_key":"fixture","model":"translator","review_model":"reviewer"}`); w.Code != 204 {
		t.Fatal(w.Code, w.Body.String())
	}
	upload := func(mode, target string) string {
		var buf bytes.Buffer
		writer := multipart.NewWriter(&buf)
		for k, v := range map[string]string{"name": "Farol", "source_text": original, "target_text": target, "mode": mode, "format": "txt", "start": map[bool]string{true: "true", false: "false"}[mode == "translation"], "pipeline": "true", "review_model": "old-reviewer"} {
			if err := writer.WriteField(k, v); err != nil {
				t.Fatal(err)
			}
		}
		writer.Close()
		req := httptest.NewRequest("POST", "/", &buf)
		req.Header.Set("Content-Type", writer.FormDataContentType())
		req.SetPathValue("project", "p")
		w := httptest.NewRecorder()
		s.createDocument(w, req, principal{Owner: true, Subject: "owner"})
		var reply struct{ ID string }
		if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &reply) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		runWorkerOnce(t)
		return reply.ID
	}
	id := upload("translation", "")
	perform := func(h func(http.ResponseWriter, *http.Request, principal), block string, data map[string]any, code int) []byte {
		t.Helper()
		buf, _ := json.Marshal(data)
		r := httptest.NewRequest("POST", "/", bytes.NewReader(buf))
		r.SetPathValue("document", id)
		r.SetPathValue("block", block)
		w := httptest.NewRecorder()
		h(w, r, principal{Owner: true, Subject: "owner"})
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	load := func() []block {
		var d document
		if err := json.Unmarshal(perform(s.getDocument, "", nil, 200), &d); err != nil {
			t.Fatal(err)
		}
		blocks, _ := documentOutline(d.Blocks)
		if len(blocks) != 16 {
			t.Fatal(d.Status, len(blocks))
		}
		return blocks
	}
	jobs := perform(s.listJobs, "", nil, 200)
	if calls.Load() != 32 || !bytes.Contains(jobs, []byte(`"issues":10`)) || !bytes.Contains(jobs, []byte(`"clear":6`)) {
		t.Fatal(calls.Load(), string(jobs))
	}
	for i, b := range load() {
		if b.Status == "approved" || b.Target != translations[i] || b.ReviewedVersion == nil {
			t.Fatal(i, b)
		}
		if _, ok := fixes[i+1]; ok {
			suggestion, _ := b.Suggestion.(map[string]any)
			perform(s.updateBlock, b.ID, map[string]any{"action": "apply_suggestion", "base_version": b.Version, "issue_id": suggestion["id"]}, 200)
		}
	}
	for i, b := range load() {
		if b.Target != expected[i] || b.Status == "approved" {
			t.Fatal(i, b.Target)
		}
		perform(s.updateBlock, b.ID, map[string]any{"action": "approve", "target": b.Target, "base_version": b.Version}, 200)
	}
	perform(s.createJob, "", map[string]any{"kind": "export", "delivery": "final", "format": "txt"}, 201)
	runWorkerOnce(t)
	var path string
	var count int
	if err := s.db.QueryRow("SELECT path,json_extract(summary,'$.approved') FROM exports WHERE document_id=?", id).Scan(&path, &count); err != nil || count != 16 {
		t.Fatal(err, count)
	}
	data, err := os.ReadFile(path)
	if err != nil || strings.TrimSpace(string(data)) != strings.Join(expected, "\n\n") {
		t.Fatal(err, string(data))
	}
	id = upload("review", string(data))
	for i, b := range load() {
		if b.Source != source[i] || b.Target != expected[i] || b.Status == "approved" {
			t.Fatal(i, b)
		}
	}
	if calls.Load() != 32 {
		t.Fatal("unexpected model request")
	}
}
