package app

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDecisionsBelongToOneOccurrence(t *testing.T) {
	s := deliveryServer(t)
	t.Setenv("NOX_SCRIBE_DATA_DIR", s.dataDir)
	if _, err := s.db.Exec(`UPDATE documents SET blocks='[{"id":"a","source":"A 10 kg B 20 kg","target":"A 12 kg B 22 kg","status":"edited"}]' WHERE id='d'`); err != nil {
		t.Fatal(err)
	}
	get := func() []map[string]any {
		var d struct {
			Blocks []struct{ QA []map[string]any }
		}
		if err := json.Unmarshal(editorialRequest(s.getDocument, "", "").Body.Bytes(), &d); err != nil {
			t.Fatal(err)
		}
		return d.Blocks[0].QA
	}
	issues := get()
	if len(issues) != 2 || issues[0]["id"] == issues[1]["id"] {
		t.Fatal(issues)
	}
	patch := func(data string, code int) {
		t.Helper()
		w := editorialRequest(s.updateBlock, "a", data)
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	patch(`{"action":"dismiss_qa","qa_index":0,"reason":"Conversão"}`, 200)
	patch(`{"action":"edit","target":"A 12 kg B 20 kg"}`, 200)
	after := get()
	if len(after) != 1 || after[0]["dismissed"] != true || after[0]["id"] != issues[0]["id"] || after[0]["decision_version"] != float64(0) {
		t.Fatal(after)
	}
	patch(`{"action":"approve","target":"A 12 kg B 20 kg"}`, 200)
	w := editorialRequest(s.createJob, "", `{"kind":"export","delivery":"final","format":"txt"}`)
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	runWorkerOnce(t)
	var summary string
	if err := s.db.QueryRow("SELECT summary FROM exports ORDER BY rowid DESC LIMIT 1").Scan(&summary); err != nil || !strings.Contains(summary, "Conversão") {
		t.Fatal(summary, err)
	}
	patch(`{"action":"edit","target":"A 13 kg B 20 kg"}`, 200)
	if get()[0]["dismissed"] == true {
		t.Fatal("changed number still dismissed")
	}
}

func TestConsistencyAcrossSections(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec(`UPDATE documents SET blocks='[
 {"id":"a","source":"Ada opens a file","target":"Ada abre o ficheiro. Tu podes continuar."},
 {"id":"b","source":"Chapter","target":"Capítulo","meta":{"heading":true}},
 {"id":"c","source":"Ask Ada about the file","target":"Pergunte a Adelina pelo arquivo. Você pode continuar."}]' WHERE id='d';
 INSERT INTO glossaries VALUES('g','Terms','owner',1);
 INSERT INTO project_glossaries VALUES('p','g');
 INSERT INTO glossary_terms(id,glossary_id,source,target,alternatives,mode) VALUES('file','g','file','ficheiro','["arquivo"]','translate');`); err != nil {
		t.Fatal(err)
	}
	body := editorialRequest(s.getDocument, "", "").Body.String()
	for _, label := range []string{"Nome · Ada", "Tratamento", "Termo · file"} {
		if !strings.Contains(body, label) {
			t.Error("missing", label)
		}
	}
}

func TestVariationBoundToEvidence(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec(`UPDATE documents SET blocks='[{"id":"a","source":"Hello","target":"Olá","status":"approved"},{"id":"b","source":"Hello","target":"Viva","status":"edited"}]' WHERE id='d'`); err != nil {
		t.Fatal(err)
	}
	group := func() consistencyGroup {
		var d document
		if err := json.Unmarshal(editorialRequest(s.getDocument, "", "").Body.Bytes(), &d); err != nil || len(d.Consistency) != 1 {
			t.Fatal(d, err)
		}
		return d.Consistency[0]
	}
	g := group()
	payload := `{"action":"accept_variation","reason":"Vozes diferentes","qa_id":"` + g.ID + `"}`
	if w := editorialRequest(s.updateBlock, "a", payload); w.Code != 200 || !group().Accepted {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := editorialRequest(s.updateBlock, "b", `{"action":"edit","target":"Boas"}`); w.Code != 200 || group().Accepted {
		t.Fatal(w.Body.String())
	}
	if w := editorialRequest(s.updateBlock, "a", payload); w.Code != 409 {
		t.Fatal(w.Body.String())
	}
}

func TestTermsAreScopedAndVersioned(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec(`INSERT INTO glossaries VALUES('g','Terms','owner',1);
 INSERT INTO project_glossaries VALUES('p','g'),('q','g');
 INSERT INTO glossary_terms(id,glossary_id,source,target,mode) VALUES('t','g','One','Un','mandatory');`); err != nil {
		t.Fatal(err)
	}
	if terms, err := s.rules("p"); err != nil || len(terms) != 0 {
		t.Errorf("ambiguous legacy rule %v %v", terms, err)
	}
	update := func(actor, version string, want int) {
		r := httptest.NewRequest("PATCH", "/", strings.NewReader(`{"source":"One","target":"Uma","source_lang":"en","target_lang":"pt-PT","mode":"mandatory","version":`+version+`}`))
		r.SetPathValue("glossary", "g")
		r.SetPathValue("term", "t")
		w := httptest.NewRecorder()
		s.addTerm(w, r, principal{Subject: actor, Owner: actor == "owner"})
		if w.Code != want {
			t.Errorf("%s %d: %s", actor, w.Code, w.Body.String())
		}
	}
	update("e", "1", 404)
	update("owner", "1", 200)
	update("owner", "1", 409)
	if terms, err := s.rules("p"); err != nil || len(terms) != 1 || terms[0].dst != "Uma" {
		t.Errorf("missing term %v %v", terms, err)
	}
	if terms, err := s.rules("q"); err != nil || len(terms) != 0 {
		t.Errorf("wrong language %v %v", terms, err)
	}
}

func TestDocumentProgressInvalidation(t *testing.T) {
	s := deliveryServer(t)
	read := func(approved int) {
		t.Helper()
		w := editorialRequest(s.listDocuments, "", "")
		var docs []document
		if err := json.Unmarshal(w.Body.Bytes(), &docs); err != nil || len(docs) != 1 || docs[0].Progress.Approved != approved {
			t.Fatal(w.Body.String(), err)
		}
		var cached int
		if err := s.db.QueryRow("SELECT json_extract(counts,'$.approved') FROM document_counts WHERE document_id='d'").Scan(&cached); err != nil || cached != approved {
			t.Fatal(cached, err)
		}
	}
	read(1)
	if w := editorialRequest(s.updateBlock, "a", `{"action":"edit","target":"Primeiro"}`); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	read(0)
}

func TestConfirmedLegacyPairUsesDocumentGlossary(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec(`UPDATE documents SET target_lang='fr',blocks='[{"id":"a","source":"One","target":"Un","status":"edited"}]' WHERE id='d';
 INSERT INTO glossaries VALUES('g','Terms','owner',1);
 INSERT INTO project_glossaries VALUES('p','g');
 INSERT INTO glossary_terms(id,glossary_id,source,target,mode,source_lang,target_lang) VALUES('pt','g','One','Um','mandatory','en','pt-PT'),('fr','g','One','Une','mandatory','en','fr');`); err != nil {
		t.Fatal(err)
	}
	w := editorialRequest(s.getDocument, "", "")
	if strings.Contains(w.Body.String(), "Esperado Um.") || !strings.Contains(w.Body.String(), "Esperado Une.") {
		t.Fatal(w.Body.String())
	}
}
