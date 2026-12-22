package app

import "strings"

// Older documents have a single whole-segment suggestion. New reviews keep
// independent anchors, with a projection of the first one for older readers.
func reviewIssues(suggestion map[string]any) []map[string]any {
	raw, _ := suggestion["issues"].([]any)
	var issues []map[string]any
	for _, value := range raw {
		if item, ok := value.(map[string]any); ok {
			issues = append(issues, item)
		}
	}
	return issues
}

func serious(issue map[string]any) bool {
	return issue["severity"] == "major" || issue["severity"] == "critical"
}

func checkProposals(doc string, b block, format string, terms []termRule) {
	s, _ := b.Suggestion.(map[string]any)
	if s == nil {
		return
	}
	b.QA = nil
	for _, issue := range append(reviewIssues(s), s) {
		if proposed, ok := issue["proposed"].(string); ok {
			b.Target = proposed
			issue["qa"] = checkedQA(doc, b, format, terms)
		}
	}
}

// Only rebase an intact, unique anchor that belonged to the version just
// edited. Conflicting alternatives stay visible and require another review.
func remainingIssues(item *block, issues []map[string]any, decided, previous string, version int64) {
	changedStart, changedEnd := -1, -1
	for _, issue := range issues {
		if issue["id"] == decided {
			anchor, _ := issue["before"].(string)
			changedStart = strings.Index(previous, anchor)
			changedEnd = changedStart + len(anchor)
			break
		}
	}
	var rest []any
	for _, issue := range issues {
		if issue["id"] == decided {
			continue
		}
		anchor, _ := issue["before"].(string)
		after, _ := issue["after"].(string)
		if previous != item.Target && issue["base_version"] == float64(version) && anchor != "" {
			pos := strings.Index(item.Target, anchor)
			old := strings.Index(previous, anchor)
			independent := old >= 0 && changedStart >= 0 && (old+len(anchor) <= changedStart || changedEnd <= old)
			if independent && pos >= 0 && !strings.Contains(item.Target[pos+1:], anchor) {
				issue["proposed"] = strings.Replace(item.Target, anchor, after, 1)
				issue["base_version"] = item.Version
			}
		}
		rest = append(rest, issue)
	}
	item.Suggestion = nil
	if len(rest) > 0 {
		projection := map[string]any{"issues": rest, "base_target": item.Target}
		for k, v := range rest[0].(map[string]any) {
			if k != "base_target" {
				projection[k] = v
			}
		}
		item.Suggestion = projection
	}
}
