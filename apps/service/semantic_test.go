package service

import (
	"strings"
	"testing"

	"customers-clawer/service/internal/portrait"
)

func TestSemanticCoverage(t *testing.T) {
	in := LeadInput{Comments: make([]Comment, 3), Scenarios: []string{"价格"}}
	yes := Decision{portrait.Fit{}, 3, "yes", 3, 1, "价格", "问学费"}
	no := Decision{portrait.Fit{}, 2, "no", 0, 0, "", "招生广告"}
	maybe := Decision{portrait.Fit{}, 1, "unsure", 0, 0, "", "上下文不足"}
	got, err := in.decisions([]Decision{yes, no, maybe})
	if err != nil || got.Decisions[0] != maybe || got.Decisions[2] != yes {
		t.Fatal("wrong association")
	}
	wrong := yes
	wrong.Scenario = 2
	for _, rows := range [][]Decision{{yes, no}, {yes, yes, no}, {wrong, no, maybe}, {yes, no, {portrait.Fit{}, 1, "no", 3, 0, "", "矛盾"}}} {
		if _, err := in.decisions(rows); err == nil {
			t.Fatal("invalid decision accepted")
		}
	}
}

func TestSemanticPromptKeepsContractWithCustomInstruction(t *testing.T) {
	custom := "结合标题与评论判断目标需求，独立选择最匹配的回复场景。"
	prompt := semanticPrompt(custom)
	for _, part := range []string{custom, "每个序号必须恰好返回一次", "no/unsure 的 score 和 scenario 都必须为 0", `{"decisions":[{"index":1,"match":"yes","score":2,"scenario":0,"demand":`} {
		if !strings.Contains(prompt, part) {
			t.Fatalf("missing response contract field: %s", part)
		}
	}
}
