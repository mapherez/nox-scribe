package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"strconv"
	"strings"
)

type undoTaskInfo struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Section string `json:"section"`
	Created int64  `json:"created"`
	Status  string `json:"status"`
}

func (s *server) authorizeUndo(w http.ResponseWriter, r *http.Request, p principal) bool {
	project, err := s.projectForDocument(r.PathValue("document"))
	if err != nil {
		writeError(w, 404, "Documento indisponível.")
		return false
	}
	return s.requireProject(w, p, project, true)
}
func (s *server) listUndoTasks(w http.ResponseWriter, r *http.Request, p principal) {
	if !s.authorizeUndo(w, r, p) {
		return
	}
	rows, err := s.db.Query(`SELECT j.id,j.kind,coalesce(a.section_title,''),j.created,j.status FROM jobs j LEFT JOIN job_activity a ON a.job_id=j.id WHERE j.document_id=? AND j.kind IN ('translate','review') AND j.status IN ('done','cancelled','failed') AND j.progress>0 ORDER BY j.created DESC,j.rowid DESC`, r.PathValue("document"))
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	tasks := []undoTaskInfo{}
	for rows.Next() {
		var t undoTaskInfo
		if err = rows.Scan(&t.ID, &t.Kind, &t.Section, &t.Created, &t.Status); err != nil {
			dbError(w, err)
			return
		}
		tasks = append(tasks, t)
	}
	if err = rows.Err(); err != nil {
		dbError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, tasks)
}

// Store only the editorial state. Source text, formatting metadata and unknown document fields
// remain in the document during restoration.
type editorialState struct {
	Reviewed   any    `json:"reviewed_version"`
	ReviewJob  any    `json:"review_job"`
	Question   any    `json:"review_question"`
	Target     string `json:"target"`
	Status     string `json:"status"`
	Suggestion any    `json:"suggestion"`
	QA         any    `json:"qa"`
	Memory     any    `json:"memory"`
}

func stateOf(b map[string]any) editorialState {
	target, _ := b["target"].(string)
	status, _ := b["status"].(string)
	return editorialState{b["reviewed_version"], b["review_job"], b["review_question"], target, status, b["suggestion"], b["qa"], b["memory"]}
}
func (s editorialState) apply(b map[string]any) {
	b["target"], b["status"] = s.Target, s.Status
	for k, v := range map[string]any{"reviewed_version": s.Reviewed, "review_job": s.ReviewJob, "review_question": s.Question, "suggestion": s.Suggestion, "qa": s.QA, "memory": s.Memory} {
		if v == nil {
			delete(b, k)
		} else {
			b[k] = v
		}
	}
}

type effect struct {
	before, after           editorialState
	changeID                int64
	blocked, undone, legacy bool
}
type undoPreview struct {
	Cleared           int    `json:"cleared"`
	ProtectedExamples []int  `json:"protected_examples,omitempty"`
	Available         int    `json:"available"`
	Protected         int    `json:"protected"`
	Restored          int    `json:"restored"`
	Reason            string `json:"reason,omitempty"`
	Token             string `json:"token"`
}

func loadEffects(tx *sql.Tx, doc, job string) (map[string]effect, error) {
	rows, err := tx.Query(`SELECT e.block_id,e.before_state,e.after_state,e.change_id,e.undone,
 EXISTS(SELECT 1 FROM changes c WHERE c.document_id=? AND c.block_id=e.block_id AND c.id>e.change_id
 AND c.action NOT IN ('undo_translate','undo_review') AND NOT EXISTS(SELECT 1 FROM job_effects newer WHERE newer.change_id=c.id AND newer.undone=1))
 FROM job_effects e WHERE e.job_id=?`, doc, job)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	m := map[string]effect{}
	for rows.Next() {
		var id, b, a string
		var e effect
		if err = rows.Scan(&id, &b, &a, &e.changeID, &e.undone, &e.blocked); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(b), &e.before); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(a), &e.after); err != nil {
			return nil, err
		}
		m[id] = e
	}
	return m, rows.Err()
}

func (s *server) undoTask(w http.ResponseWriter, r *http.Request, p principal) {
	if !s.authorizeUndo(w, r, p) {
		return
	}
	doc, job := r.PathValue("document"), r.PathValue("job")
	apply := r.Method == http.MethodPost
	var input struct {
		Token string `json:"token"`
	}
	if apply && (decode(r, &input) != nil || input.Token == "") {
		writeError(w, 400, "Abre a pré-visualização antes de anular.")
		return
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	// Acquire the writer lock before rechecking the preview. Concurrent edits and duplicate
	// confirmations then see either the entire restoration or its previous state.
	if apply {
		if _, err = tx.Exec("UPDATE jobs SET updated=updated WHERE id=? AND document_id=?", job, doc); err != nil {
			dbError(w, err)
			return
		}
	}
	var raw, kind string
	var version, progress, started, revision int64
	err = tx.QueryRow(`SELECT d.blocks,d.revision,j.kind,coalesce(json_extract(j.options,'$.undo_version'),0),j.progress,coalesce(a.started,j.created)
 FROM live_documents d JOIN jobs j ON j.document_id=d.id LEFT JOIN job_activity a ON a.job_id=j.id
 WHERE d.id=? AND j.id=? AND j.kind IN ('translate','review') AND j.status IN ('done','failed','cancelled')`, doc, job).Scan(&raw, &revision, &kind, &version, &progress, &started)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 404, "Tarefa indisponível.")
		return
	}
	if err != nil {
		dbError(w, err)
		return
	}
	var active bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM jobs WHERE document_id=? AND status IN ('queued','waiting_import','running'))", doc).Scan(&active); err != nil {
		dbError(w, err)
		return
	}
	if active {
		writeError(w, 409, "Aguarda que a tarefa em curso termine para anular alterações.")
		return
	}
	var blocks []map[string]any
	if err = json.Unmarshal([]byte(raw), &blocks); err != nil {
		dbError(w, err)
		return
	}
	effects, err := loadEffects(tx, doc, job)
	if err != nil {
		dbError(w, err)
		return
	}
	var view undoPreview
	if version == 0 {
		view.Reason, err = legacyEffects(tx, doc, job, kind, progress, started, blocks, effects)
		if err != nil {
			dbError(w, err)
			return
		}
	}
	ids := []string{}
	number := 0
	for _, b := range blocks {
		id, _ := b["id"].(string)
		source, _ := b["source"].(string)
		status, _ := b["status"].(string)
		if editableBlock(block{Source: source, Status: status, Meta: b["meta"]}) {
			number++
		}
		e, ok := effects[id]
		if !ok {
			continue
		}
		switch {
		case e.undone:
			view.Restored++
		case e.blocked || b["status"] == "approved" || !reflect.DeepEqual(stateOf(b), e.after):
			view.Protected++
			if len(view.ProtectedExamples) < 8 {
				view.ProtectedExamples = append(view.ProtectedExamples, number)
			}
		default:
			ids = append(ids, id)
			if strings.TrimSpace(e.before.Target) == "" && strings.TrimSpace(e.after.Target) != "" {
				view.Cleared++
			}
		}
	}
	view.Available = len(ids)
	view.Token = tokenHash(job + "|" + strconv.FormatInt(revision, 10) + "|" + strings.Join(ids, "|"))
	w.Header().Set("Cache-Control", "no-store")
	if !apply {
		writeJSON(w, 200, view)
		return
	}
	if view.Token != input.Token && !(view.Available == 0 && view.Restored > 0) {
		writeError(w, 409, "O documento mudou. Confirma a pré-visualização atualizada.")
		return
	}
	pending := make(map[string]bool, len(ids))
	for _, id := range ids {
		pending[id] = true
	}
	for _, b := range blocks {
		id, _ := b["id"].(string)
		if !pending[id] {
			continue
		}
		e := effects[id]
		if e.before.Target != e.after.Target {
			version, _ := b["version"].(float64)
			b["version"] = version + 1
		}
		e.before.apply(b)
		if e.before.Target != e.after.Target {
			delete(b, "reviewed_version")
		}
		if e.legacy {
			before, _ := json.Marshal(e.before)
			after, _ := json.Marshal(e.after)
			_, err = tx.Exec("INSERT INTO job_effects(job_id,block_id,before_state,after_state,change_id,undone) VALUES(?,?,?,?,?,1)", job, id, string(before), string(after), e.changeID)
		} else {
			_, err = tx.Exec("UPDATE job_effects SET undone=1 WHERE job_id=? AND block_id=?", job, id)
		}
		if err == nil {
			_, err = tx.Exec("UPDATE job_results SET outcome='undone' WHERE job_id=? AND block_id=?", job, id)
		}
		if err == nil {
			_, err = tx.Exec("INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES(?,?,?,?,?,?,unixepoch())", doc, id, p.Subject, "undo_"+kind, e.after.Target, e.before.Target)
		}
		if err != nil {
			dbError(w, err)
			return
		}
	}
	if len(ids) > 0 {
		updated, err := json.Marshal(blocks)
		if err != nil {
			dbError(w, err)
			return
		}
		if _, err = tx.Exec("UPDATE documents SET blocks=? WHERE id=?", string(updated), doc); err != nil {
			dbError(w, err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 200, map[string]int{"restored": len(ids), "protected": view.Protected})
}

// Older workers stored the input blocks and committed cursor in the job, but wrote no
// per-job output journal. Only reconstruct unambiguous runs and untouched segments.
func legacyEffects(tx *sql.Tx, doc, job, kind string, progress, started int64, current []map[string]any, effects map[string]effect) (string, error) {
	var options string
	err := tx.QueryRow("SELECT options FROM jobs WHERE id=?", job).Scan(&options)
	if err != nil {
		return "", err
	}
	var snapshot struct {
		Blocks      []block          `json:"blocks"`
		Section     *documentSection `json:"section"`
		MissingOnly bool             `json:"missing_only"`
		Model       string           `json:"model"`
	}
	if err = json.Unmarshal([]byte(options), &snapshot); err != nil {
		return "", err
	}
	if snapshot.Blocks == nil {
		return "O histórico desta tarefa antiga é insuficiente para repor com segurança os segmentos sem registo individual.", nil
	}
	// Unjournalled reviews left no change record. Another old task with a potentially
	// overlapping scope makes attribution ambiguous, including same-second completions.
	first, last := 0, len(snapshot.Blocks)
	if snapshot.Section != nil && snapshot.Section.Index >= 0 && snapshot.Section.End > snapshot.Section.Index {
		first, last = snapshot.Section.Index, snapshot.Section.End
	}
	var overlap bool
	err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM jobs WHERE document_id=? AND id<>? AND kind IN ('translate','review') AND progress>0 AND updated>=?
       AND coalesce(json_extract(options,'$.undo_version'),0)=0
       AND (coalesce(json_extract(options,'$.section.end'),0)<=coalesce(json_extract(options,'$.section.index'),0)
          OR (coalesce(json_extract(options,'$.section.index'),0)<? AND json_extract(options,'$.section.end')>?)))`, doc, job, started, last, first).Scan(&overlap)
	if err != nil {
		return "", err
	}
	if overlap {
		return "Há outras tarefas antigas que abrangem os mesmos segmentos. O histórico não permite distinguir as alterações com segurança.", nil
	}
	live := map[string]editorialState{}
	for _, b := range current {
		id, _ := b["id"].(string)
		live[id] = stateOf(b)
	}
	type change struct {
		id                           int64
		action, actor, before, after string
	}
	audit := map[string][]change{}
	rows, err := tx.Query("SELECT id,block_id,action,actor,before_text,after_text FROM changes WHERE document_id=? AND created>=? ORDER BY id", doc, started)
	if err != nil {
		return "", err
	}
	for rows.Next() {
		var id string
		var c change
		if err = rows.Scan(&c.id, &id, &c.action, &c.actor, &c.before, &c.after); err != nil {
			rows.Close()
			return "", err
		}
		audit[id] = append(audit[id], c)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return "", err
	}
	scope := snapshot.Section == nil
	for _, b := range snapshot.Blocks {
		if progress <= 0 {
			break
		}
		if !editableBlock(b) {
			continue
		}
		if snapshot.Section != nil && b.ID == snapshot.Section.ID {
			scope = true
		}
		included := scope
		if snapshot.Section != nil && b.ID == snapshot.Section.LastID {
			scope = false
		}
		if !included || strings.TrimSpace(b.Target) != "" && (b.Status == "approved" || kind == "translate" && (b.Status == "edited" || snapshot.MissingOnly)) {
			continue
		}
		progress--
		if _, ok := effects[b.ID]; ok {
			continue
		}
		after, ok := live[b.ID]
		if !ok {
			continue
		}
		before := editorialState{nil, nil, nil, b.Target, b.Status, b.Suggestion, b.QA, b.Memory}
		e := effect{before: before, after: after, legacy: true}
		records := audit[b.ID]
		if kind == "translate" {
			if len(records) == 1 && records[0].action == "ai_translate" && records[0].actor == "model:"+snapshot.Model && records[0].before == before.Target && records[0].after == after.Target && after.Status == "draft" {
				e.changeID = records[0].id
			} else {
				e.blocked = true
			}
		} else {
			e.blocked = len(records) > 0 || before.Target != after.Target || !inSet(after.Status, "edited", "suggested", "reviewed")
		}
		if e.blocked || !reflect.DeepEqual(before, after) {
			effects[b.ID] = e
		}
	}
	return "", nil
}
