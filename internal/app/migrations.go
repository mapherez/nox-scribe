package app

import (
	"database/sql"
	"fmt"
	"regexp"
)

const schemaVersion = 2

var languageCode = regexp.MustCompile(`^[a-zA-Z]{2,3}(-[a-zA-Z]{4})?(-([a-zA-Z]{2}|[0-9]{3}))?$`)

func migrate(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var version int
	if err = tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > schemaVersion || version < 0 {
		return fmt.Errorf("versão da base de dados incompatível (%d)", version)
	}
	if version == 0 {
		if err = bootstrap(tx); err != nil {
			return err
		}
		if _, err = tx.Exec(deliverySchema); err != nil {
			return fmt.Errorf("migração 1: %w", err)
		}
		// Resource edits can race with generation. Invalidate only the projects
		// that use a changed glossary, including removal and restoration.
		for _, table := range []string{"glossary_terms", "project_glossaries", "trash_contents"} {
			for _, op := range []string{"INSERT", "DELETE", "UPDATE"} {
				ref := "NEW"
				if op == "DELETE" {
					ref = "OLD"
				}
				where := "project_id IN (SELECT project_id FROM project_glossaries WHERE glossary_id=" + ref + ".glossary_id)"
				if table == "project_glossaries" {
					where = "project_id=" + ref + ".project_id"
				}
				if table == "trash_contents" {
					where = ref + ".kind IN ('term','glossary') AND project_id IN (SELECT project_id FROM project_glossaries WHERE glossary_id=" + ref + ".id OR glossary_id IN (SELECT glossary_id FROM glossary_terms WHERE id=" + ref + ".id))"
				}
				if _, err = tx.Exec(fmt.Sprintf("CREATE TRIGGER revision_%s_%s AFTER %s ON %s BEGIN UPDATE documents SET revision=revision+1 WHERE %s; END", table, op, op, table, where)); err != nil {
					return err
				}
			}
		}
		if _, err = tx.Exec("PRAGMA user_version=1"); err != nil {
			return err
		}
	}
	if version < 2 {
		if _, err = tx.Exec(contextSchema); err != nil {
			return fmt.Errorf("migração 2: %w", err)
		}
	}
	if _, err = tx.Exec(`INSERT INTO collaborators(email,subject) SELECT email,MAX(subject) FROM members GROUP BY email ON CONFLICT(email) DO NOTHING`); err != nil {
		return err
	}
	return tx.Commit()
}

const deliverySchema = `
ALTER TABLE documents ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE documents ADD COLUMN source_lang TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN target_lang TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN pair_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE exports ADD COLUMN source_lang TEXT NOT NULL DEFAULT '';
ALTER TABLE exports ADD COLUMN target_lang TEXT NOT NULL DEFAULT '';
ALTER TABLE exports ADD COLUMN summary TEXT NOT NULL DEFAULT 'null';
ALTER TABLE changes ADD COLUMN reason TEXT NOT NULL DEFAULT '';
UPDATE documents SET (source_lang,target_lang)=(SELECT source_lang,target_lang FROM projects WHERE id=documents.project_id);
UPDATE documents SET pair_reason=CASE
 WHEN EXISTS(SELECT 1 FROM jobs WHERE document_id=documents.id AND
   CASE WHEN json_valid(options) THEN json_type(options,'$.project') IS NOT NULL AND
    (json_extract(options,'$.project.source_lang') IS NOT documents.source_lang OR
     json_extract(options,'$.project.target_lang') IS NOT documents.target_lang)
    ELSE 1 END)
 OR EXISTS(SELECT 1 FROM memory_entries e WHERE e.origin_document=documents.id AND
   (e.source_lang<>documents.source_lang OR e.target_lang<>documents.target_lang))
 THEN 'O histórico indica línguas diferentes das do projeto.'
 WHEN NOT EXISTS(SELECT 1 FROM jobs WHERE document_id=documents.id AND json_valid(options)
   AND json_type(options,'$.project')='object')
 THEN 'Falta um registo comprovativo das línguas na importação antiga.'
 ELSE '' END;
-- The old accept_suggestion action marked drafts as approved without a human approval.
UPDATE documents AS d SET blocks=(
 SELECT json_group_array(json(CASE WHEN b.value->>'status'='approved' AND
  (SELECT c.action FROM changes c WHERE c.document_id=d.id AND c.block_id=b.value->>'id'
   AND c.action IN ('approve','accept_suggestion','edit','apply_suggestion') ORDER BY c.id DESC LIMIT 1)='accept_suggestion'
 THEN json_set(b.value,'$.status','edited') ELSE b.value END))
 FROM json_each(d.blocks) b
) WHERE EXISTS(SELECT 1 FROM changes WHERE document_id=d.id AND action='accept_suggestion');
CREATE TRIGGER document_pair AFTER INSERT ON documents BEGIN
 UPDATE documents SET (source_lang,target_lang)=(SELECT source_lang,target_lang FROM projects WHERE id=NEW.project_id) WHERE id=NEW.id;
END;
CREATE TRIGGER document_revision AFTER UPDATE OF blocks,status,warnings,source_lang,target_lang,pair_reason ON documents
BEGIN UPDATE documents SET revision=OLD.revision+1 WHERE id=NEW.id; END;
`

const contextSchema = `
ALTER TABLE job_activity ADD COLUMN diagnostics TEXT NOT NULL DEFAULT '{}';
CREATE TABLE document_counts(
 document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
 counts TEXT NOT NULL
);
CREATE TRIGGER invalidate_counts AFTER UPDATE OF blocks ON documents BEGIN
 DELETE FROM document_counts WHERE document_id=NEW.id;
END;
CREATE TABLE job_results(
 job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
 block_id TEXT NOT NULL, outcome TEXT NOT NULL,version INTEGER NOT NULL,
 PRIMARY KEY(job_id,block_id)
);
CREATE UNIQUE INDEX one_review_per_job ON jobs(json_extract(options,'$.parent_job'))
 WHERE kind='review' AND json_valid(options);
ALTER TABLE projects ADD COLUMN review_model TEXT NOT NULL DEFAULT '';
ALTER TABLE changes ADD COLUMN issue_id TEXT NOT NULL DEFAULT '';
ALTER TABLE changes ADD COLUMN review_job TEXT NOT NULL DEFAULT '';
ALTER TABLE changes ADD COLUMN base_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN address TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN spelling TEXT NOT NULL DEFAULT '';
CREATE TABLE memory_validations (
 entry_id TEXT PRIMARY KEY REFERENCES memory_entries(id) ON DELETE CASCADE,
 actor TEXT NOT NULL CHECK(length(trim(actor))>0), created INTEGER NOT NULL
);
ALTER TABLE glossary_terms ADD COLUMN source_lang TEXT NOT NULL DEFAULT '';
ALTER TABLE glossary_terms ADD COLUMN target_lang TEXT NOT NULL DEFAULT '';
ALTER TABLE glossary_terms ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- An unbound legacy rule is safe only while there is one possible pair.
CREATE VIEW glossary_pairs AS
 SELECT DISTINCT a.glossary_id,p.source_lang,p.target_lang
 FROM project_glossaries a JOIN projects p ON p.id=a.project_id;
UPDATE glossary_terms AS t SET (source_lang,target_lang)=(
 SELECT source_lang,target_lang FROM glossary_pairs WHERE glossary_id=t.glossary_id)
 WHERE (SELECT count(*) FROM glossary_pairs WHERE glossary_id=t.glossary_id)=1;
CREATE VIEW attached_rules AS
 SELECT a.project_id,t.*,g.name,
 (t.source_lang='' AND (SELECT count(*) FROM glossary_pairs WHERE glossary_id=t.glossary_id)>1) AS ambiguous
 FROM project_glossaries a JOIN live_glossaries g ON g.id=a.glossary_id
 JOIN live_glossary_terms t ON t.glossary_id=g.id;
CREATE VIEW project_rules AS
 SELECT t.* FROM attached_rules t JOIN projects p ON t.project_id=p.id
 WHERE t.source_lang='' OR (t.source_lang=p.source_lang AND t.target_lang=p.target_lang);
CREATE VIEW document_rules AS
 SELECT d.id AS document_id,t.* FROM live_documents d JOIN projects p ON p.id=d.project_id
 JOIN attached_rules t ON t.project_id=d.project_id
 WHERE (t.source_lang='' AND d.source_lang=p.source_lang AND d.target_lang=p.target_lang)
 OR (t.source_lang=d.source_lang AND t.target_lang=d.target_lang);
PRAGMA user_version=2;

-- Linking a second language pair can invalidate unbound rules elsewhere.
CREATE TRIGGER pairs_linked AFTER INSERT ON project_glossaries BEGIN
 UPDATE documents SET revision=revision+1 WHERE project_id IN
 (SELECT project_id FROM project_glossaries WHERE glossary_id=NEW.glossary_id AND project_id<>NEW.project_id);
END;
CREATE TRIGGER pairs_unlinked AFTER DELETE ON project_glossaries BEGIN
 UPDATE documents SET revision=revision+1 WHERE project_id IN
 (SELECT project_id FROM project_glossaries WHERE glossary_id=OLD.glossary_id);
END;
CREATE TRIGGER pairs_changed AFTER UPDATE OF source_lang,target_lang ON projects
WHEN OLD.source_lang<>NEW.source_lang OR OLD.target_lang<>NEW.target_lang BEGIN
 UPDATE documents SET revision=revision+1 WHERE project_id IN
 (SELECT project_id FROM project_glossaries WHERE glossary_id IN
 (SELECT glossary_id FROM project_glossaries WHERE project_id=NEW.id));
END;
`
