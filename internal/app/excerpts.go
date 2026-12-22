package app

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"
)

// DOCX stores the original as plain text and the translation with the editor's
// bold/italic markup. Decode only the entities the importer actually escapes.
var plainDOCX = strings.NewReplacer("<b>", "", "</b>", "", "<i>", "", "</i>", "")
var docxEntities = strings.NewReplacer("&lt;", "<", "&gt;", ">", "&amp;", "&")

func plainTarget(target, format string) string {
	if format == "docx" {
		return docxEntities.Replace(plainDOCX.Replace(target))
	}
	return target
}

type excerptSegment struct{ source, target, format, sourceLang, targetLang, status string }

func readExcerptSegment(tx *sql.Tx, documentID, blockID string) (v excerptSegment, err error) {
	err = tx.QueryRow(`SELECT b.value->>'source',coalesce(b.value->>'target',''),d.format,d.source_lang,d.target_lang,b.value->>'status'
 FROM live_documents d JOIN live_projects p ON p.id=d.project_id JOIN json_each(d.blocks) b
 WHERE d.id=? AND d.pair_reason='' AND b.value->>'id'=? AND coalesce(json_extract(b.value,'$.meta.kind'),'') NOT IN ('code','separator')`, documentID, blockID).Scan(&v.source, &v.target, &v.format, &v.sourceLang, &v.targetLang, &v.status)
	if err == nil && (v.status == "protected" || strings.TrimSpace(v.source) == "") {
		err = sql.ErrNoRows
	}
	return
}

func (s *server) saveMemoryExcerpt(w http.ResponseWriter, r *http.Request, p principal) {
	doc := r.PathValue("document")
	project, err := s.projectForDocument(doc)
	if err != nil {
		writeError(w, 404, "Documento indisponível.")
		return
	}
	if !s.requireProject(w, p, project, true) {
		return
	}
	var input struct {
		Source   string  `json:"source"`
		Target   string  `json:"target"`
		Validate bool    `json:"validate"`
		Base     *string `json:"base_target"`
	}
	if decode(r, &input) != nil || input.Base == nil {
		writeError(w, 400, "Escolhe o original e a tradução do excerto.")
		return
	}
	source, target := strings.TrimSpace(input.Source), strings.TrimSpace(input.Target)
	if source == "" || target == "" {
		writeError(w, 400, "Preenche os dois lados do excerto.")
		return
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	memory := "project-" + project
	// Serialize duplicate saves with edits and moves to the trash before reading the pair.
	result, err := tx.Exec("UPDATE memories SET name=name WHERE id=? AND id IN (SELECT id FROM live_memories)", memory)
	if err != nil {
		dbError(w, err)
		return
	}
	n, err := result.RowsAffected()
	if err != nil {
		dbError(w, err)
		return
	}
	if n == 0 {
		writeError(w, 409, "A memória do projeto está indisponível. Verifica se está no Lixo.")
		return
	}
	segment, err := readExcerptSegment(tx, doc, r.PathValue("block"))
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 404, "Segmento indisponível.")
		return
	}
	if err != nil {
		dbError(w, err)
		return
	}
	if segment.target != *input.Base {
		writeError(w, 409, "A tradução mudou. Fecha esta janela e escolhe o excerto na versão atual.")
		return
	}
	plain := plainTarget(segment.target, segment.format)
	if !strings.Contains(segment.source, source) || !strings.Contains(plain, target) {
		writeError(w, 400, "Cada excerto tem de fazer parte do texto do respetivo segmento.")
		return
	}
	// Legacy approvals of a whole DOCX segment stored its inline formatting.
	legacyTarget := target
	if segment.format == "docx" && source == segment.source && target == strings.TrimSpace(plain) {
		legacyTarget = segment.target
	}
	hash := normalizedHash(source)
	var entry string
	var trashed bool
	err = tx.QueryRow(`SELECT e.id, EXISTS(SELECT 1 FROM trash t WHERE t.kind='entry' AND t.id=e.id) AS trashed
 FROM memory_entries e WHERE memory_id=? AND source_lang=? AND target_lang=? AND source_hash=? AND source=? AND target IN (?,?) AND origin_document=?
 AND NOT EXISTS(SELECT 1 FROM trash_contents c WHERE c.kind='entry' AND c.id=e.id AND (c.root_kind<>'entry' OR c.root_id<>e.id))
 ORDER BY trashed,e.created,e.id LIMIT 1`, memory, segment.sourceLang, segment.targetLang, hash, source, target, legacyTarget, doc).Scan(&entry, &trashed)
	state := "existing"
	if errors.Is(err, sql.ErrNoRows) {
		entry = randomHex(16)
		state = "created"
		_, err = tx.Exec("INSERT INTO memory_entries(id,memory_id,source_lang,target_lang,source_hash,source,target,origin_document,created) VALUES(?,?,?,?,?,?,?,?,unixepoch())", entry, memory, segment.sourceLang, segment.targetLang, hash, source, target, doc)
	} else if err == nil && trashed {
		state = "restored"
		_, err = tx.Exec("DELETE FROM trash WHERE kind='entry' AND id=?", entry)
		if err == nil {
			_, err = tx.Exec(bumpTrashVersion)
		}
	}
	if err == nil && input.Validate {
		if strings.TrimSpace(p.Subject) == "" {
			writeError(w, 400, "Identifica o autor da validação.")
			return
		}
		_, err = tx.Exec("INSERT OR IGNORE INTO memory_validations VALUES(?,?,unixepoch())", entry, p.Subject)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"id": entry, "state": state})
}

// An excerpt can occur inside a longer segment. For space-delimited languages,
// avoid proposing a short word just because it is part of a different word.
func containsExcerpt(text, part string) bool {
	word := func(c rune) bool {
		return (unicode.IsLetter(c) && !unicode.In(c, unicode.Han, unicode.Hiragana, unicode.Katakana)) || unicode.IsNumber(c) || unicode.IsMark(c)
	}
	if part == "" {
		return false
	}
	first, _ := utf8.DecodeRuneInString(part)
	last, _ := utf8.DecodeLastRuneInString(part)
	for from := 0; from < len(text); {
		at := strings.Index(text[from:], part)
		if at < 0 {
			return false
		}
		at += from
		end := at + len(part)
		left, _ := utf8.DecodeLastRuneInString(text[:at])
		right, _ := utf8.DecodeRuneInString(text[end:])
		if (!word(left) || !word(first)) && (!word(right) || !word(last)) {
			return true
		}
		_, size := utf8.DecodeRuneInString(text[at:])
		from = at + size
	}
	return false
}

func (s *server) blockMemoryMatches(w http.ResponseWriter, r *http.Request, p principal) {
	doc := r.PathValue("document")
	project, err := s.projectForDocument(doc)
	if err != nil {
		writeError(w, 404, "Documento indisponível.")
		return
	}
	if !s.requireProject(w, p, project, false) {
		return
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	seg, err := readExcerptSegment(tx, doc, r.PathValue("block"))
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, 404, "Segmento indisponível.")
		return
	}
	if err != nil {
		dbError(w, err)
		return
	}
	rows, err := tx.Query(`SELECT e.id,e.source,e.target,m.name, EXISTS(SELECT 1 FROM memory_validations v WHERE v.entry_id=e.id),e.source_hash=? AS exact FROM project_memories a
 JOIN live_memories m ON m.id=a.memory_id JOIN live_entries e ON e.memory_id=m.id
 WHERE a.project_id=? AND e.source_lang=? AND e.target_lang=? AND (e.source_hash=? OR instr(?,e.source)>0)
 ORDER BY exact DESC,e.created DESC,e.id`, normalizedHash(seg.source), project, seg.sourceLang, seg.targetLang, normalizedHash(seg.source), seg.source)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	type match struct {
		ID        string `json:"id"`
		Source    string `json:"source"`
		Target    string `json:"target"`
		Name      string `json:"name"`
		Validated bool   `json:"validated"`
		Exact     bool   `json:"exact"`
	}
	out := []match{}
	for len(out) < 20 && rows.Next() {
		var m match
		if err = rows.Scan(&m.ID, &m.Source, &m.Target, &m.Name, &m.Validated, &m.Exact); err != nil {
			dbError(w, err)
			return
		}
		if m.Exact || containsExcerpt(seg.source, m.Source) {
			out = append(out, m)
		}
	}
	if err = rows.Err(); err != nil {
		dbError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, out)
}
