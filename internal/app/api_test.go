package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestProjectRolesAndQADecisions(t *testing.T) {
	db, err := openDB(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &server{db: db, ownerEmail: "owner@example.test"}
	owner := principal{Subject: "auth-owner", Email: "owner@example.test", Owner: true}
	create := httptest.NewRecorder()
	s.createProject(create, httptest.NewRequest(http.MethodPost, "/api/projects", bytes.NewBufferString(`{"name":"Paper","kind":"scientific","source_lang":"en","target_lang":"pt-PT"}`)), owner)
	if create.Code != 201 {
		t.Fatalf("create project: %d %s", create.Code, create.Body.String())
	}
	var project project
	if err = json.Unmarshal(create.Body.Bytes(), &project); err != nil {
		t.Fatal(err)
	}
	var defaultGlossary string
	if err = db.QueryRow("SELECT glossary_id FROM project_glossaries WHERE project_id=?", project.ID).Scan(&defaultGlossary); err != nil || defaultGlossary != "project-"+project.ID {
		t.Fatalf("missing project glossary: %q %v", defaultGlossary, err)
	}
	memberReq := httptest.NewRequest(http.MethodPut, "/api/projects/"+project.ID+"/members/collab@example.test", bytes.NewBufferString(`{"role":"reader"}`))
	memberReq.SetPathValue("project", project.ID)
	memberReq.SetPathValue("email", "collab@example.test")
	memberResult := httptest.NewRecorder()
	s.setMember(memberResult, memberReq, owner)
	if memberResult.Code != 200 {
		t.Fatalf("add member: %d %s", memberResult.Code, memberResult.Body.String())
	}
	reader := principal{Subject: "auth-reader", Email: "collab@example.test"}
	if role, err := s.role(reader, project.ID); err != nil || role != "reader" {
		t.Fatalf("role=%q err=%v", role, err)
	}
	if s.requireProject(httptest.NewRecorder(), reader, project.ID, true) {
		t.Fatal("reader could edit")
	}
	if !s.requireProject(httptest.NewRecorder(), reader, project.ID, false) {
		t.Fatal("reader could not read")
	}
	if _, err := db.Exec("INSERT INTO glossaries(id,name,owner_subject,created) VALUES('g','Terms',?,1)", owner.Subject); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO project_glossaries(project_id,glossary_id) VALUES(?, 'g')", project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO glossary_terms(id,glossary_id,source,target,alternatives,mode) VALUES('term','g','network','rede','[]','translate')"); err != nil {
		t.Fatal(err)
	}
	issues := makeQA("network {name} 42", "net {nome} 43", project.ID, s)
	if len(issues) != 3 {
		t.Fatalf("expected 3 QA issues, got %v", issues)
	}
}
