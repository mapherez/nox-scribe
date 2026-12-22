package app

func needsPairs(blocks []block) bool {
	for _, b := range blocks {
		meta, _ := b.Meta.(map[string]any)
		if meta["pair_index"] != nil || meta["unmatched"] != nil {
			return true
		}
	}
	return false
}

// Only the original moves. IDs, protected layout and file offsets belong to
// the translation and must survive a correction of the bilingual mapping.
func alignPairs(id string, blocks []block, pairs []int, pending bool, format string, terms []termRule) bool {
	type original struct {
		text                string
		path, rich, heading any
	}
	var originals []original
	var targets []*block
	for i := range blocks {
		b := &blocks[i]
		meta, _ := b.Meta.(map[string]any)
		if meta["unmatched"] != nil && !pending {
			return false
		}
		if meta["pair_index"] != nil {
			targets = append(targets, b)
		}
		if meta["unmatched"] == "source" || editableBlock(*b) {
			originals = append(originals, original{b.Source, meta["source_path"], meta["rich_source"], meta["heading"]})
		}
	}
	if len(pairs) != len(targets) || (!pending && len(originals) != len(targets)) {
		return false
	}
	seen := make(map[int]bool)
	for i, index := range pairs {
		b := targets[i]
		meta := b.Meta.(map[string]any)
		meta["pair_index"] = index
		if pending && index == -1 {
			continue
		}
		if index < 0 || index >= len(originals) || seen[index] {
			return false
		}
		seen[index] = true
		if !pending {
			src := originals[index]
			b.Source = src.text
			meta["source_path"], meta["rich_source"], meta["heading"] = src.path, src.rich, src.heading
			b.QA = checkedQA(id, *b, format, terms)
		}
	}
	return true
}
