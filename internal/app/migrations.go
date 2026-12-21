package app

import (
	"database/sql"
	"fmt"
	"regexp"
)

const schemaVersion = 1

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
