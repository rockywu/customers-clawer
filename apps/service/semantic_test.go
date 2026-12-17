package service

import "testing"

func TestSemanticCoverage(t *testing.T) {
	in := LeadInput{Comments: make([]Comment, 3), Scenarios: []string{"价格"}}
	yes := Decision{3, "yes", 3, 1, "价格", "问学费"}
	no := Decision{2, "no", 0, 0, "", "招生广告"}
	maybe := Decision{1, "unsure", 0, 0, "", "上下文不足"}
	got, err := in.decisions([]Decision{yes, no, maybe})
	if err != nil || got.Decisions[0] != maybe || got.Decisions[2] != yes {
		t.Fatal("wrong association")
	}
	wrong := yes
	wrong.Scenario = 2
	for _, rows := range [][]Decision{{yes, no}, {yes, yes, no}, {wrong, no, maybe}, {yes, no, {1, "no", 3, 0, "", "矛盾"}}} {
		if _, err := in.decisions(rows); err == nil {
			t.Fatal("invalid decision accepted")
		}
	}
}
