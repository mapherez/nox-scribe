package app

import (
	"strings"
	"testing"
)

func TestDecideSeparateIssues(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec(`UPDATE documents SET blocks='[{"id":"a","source":"Visitors may stay until sunset.","target":"Devem ficar até amanhã.","status":"suggested","reviewed_version":0,"suggestion":{"proposed":"Podem ficar até amanhã.","severity":"major","issues":[{"id":"x","job_id":"review","base_version":0,"before":"Devem","after":"Podem","severity":"major","proposed":"Podem ficar até amanhã."},{"id":"y","job_id":"review","base_version":0,"before":"amanhã","after":"ao pôr do sol","severity":"major","proposed":"Devem ficar até ao pôr do sol."}]}}]' WHERE id='d'`); err != nil {
		t.Fatal(err)
	}
	patch := func(payload string, status int) string {
		t.Helper()
		w := editorialRequest(s.updateBlock, "a", payload)
		if w.Code != status {
			t.Fatalf("%d: %s", w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	patch(`{"action":"apply_suggestion"}`, 409)
	first := patch(`{"action":"apply_suggestion","issue_id":"x","base_version":0}`, 200)
	if !strings.Contains(first, "Podem ficar até ao pôr do sol.") || !strings.Contains(first, `"base_version":1`) {
		t.Fatal(first)
	}
	patch(`{"action":"approve","target":"Podem ficar até amanhã."}`, 409)
	patch(`{"action":"reject_suggestion","issue_id":"y","base_version":1}`, 400)
	after := patch(`{"action":"reject_suggestion","issue_id":"y","base_version":1,"reason":"Confirmado pelo autor"}`, 200)
	if strings.Contains(after, `"suggestion":`) || !strings.Contains(after, `"target":"Podem ficar até amanhã."`) || !strings.Contains(after, `"status":"edited"`) {
		t.Fatal(after)
	}
	var n int
	if err := s.db.QueryRow("SELECT count(*) FROM changes WHERE issue_id IN ('x','y') AND actor='owner' AND review_job='review'").Scan(&n); err != nil || n != 2 {
		t.Fatal(n, err)
	}
}

func TestPipelineSelection(t *testing.T) {
	s := deliveryServer(t)
	if _, err := s.db.Exec(`INSERT INTO config VALUES('omlx_base_url','https://fixture.invalid/v1'),('omlx_api_key','fixture'),('default_model','selected'); UPDATE documents SET blocks='[{"id":"a","source":"One","target":"Um","status":"approved"},{"id":"b","source":"Two","target":"","status":"pending"},{"id":"c","source":"Three","target":"Três","status":"edited"}]' WHERE id='d'`); err != nil {
		t.Fatal(err)
	}
	post := func(raw string, code int) {
		t.Helper()
		w := editorialRequest(s.createJob, "", raw)
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	post(`{"kind":"translate_review","model":"m","range":{"first_id":"a","last_id":"a"}}`, 409)
	body := `{"kind":"translate_review","model":"m","review_model":"r","range":{"first_id":"b","last_id":"c"}}`
	post(body, 201)
	post(body, 409)
	var options string
	if err := s.db.QueryRow("SELECT options FROM jobs WHERE document_id='d' AND status='queued' AND kind='translate' AND total=1").Scan(&options); err != nil || !strings.Contains(options, `"selection":["b","c"]`) {
		t.Fatal(options, err)
	}
}

func TestOverlappingLaterProposalStaysStale(t *testing.T) {
	issues := []map[string]any{
		{"id": "a", "before": "ficheiro", "after": "ficheiro local", "base_version": float64(2)},
		{"id": "b", "before": "ficheiro", "after": "documento", "base_version": float64(2)},
	}
	item := block{Target: "Abre o ficheiro local.", Version: 3}
	remainingIssues(&item, issues, "a", "Abre o ficheiro.", 2)
	if issues[1]["base_version"] != float64(2) {
		t.Fatal("overlapping edit silently rebased")
	}
}
