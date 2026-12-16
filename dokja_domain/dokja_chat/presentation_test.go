package chat

import (
	"strings"
	"testing"
)

func TestMathPlanRendersEveryFormulaAndKeepsFallback(t *testing.T) {
	for _, tc := range []struct {
		expression, extra string
		images            int
	}{
		{`x^2+1`, "", 1},
		{`x^2+1`, "image: true\n", 1},
		{`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`, "", 1},
	} {
		block := "```math\nlatex: " + tc.expression + "\ntext: readable formula\n" + tc.extra + "```\n"
		plan := PlanMath("Before\n" + block + "After")
		if plan.Text != "Before\nreadable formula\nAfter" || len(plan.Images) != tc.images {
			t.Fatalf("unexpected presentation: %#v", plan)
		}
	}
}

func TestMathPlanPreservesRawSourceAndBoundsImages(t *testing.T) {
	source := "```latex\n\\frac{a}{b}\n```\n"
	if plan := PlanMath(source); plan.Text != source || len(plan.Images) != 0 {
		t.Fatal("LaTeX requested as source was interpreted as a render request")
	}
	block := "```math\nlatex: x\ntext: fallback\nimage: true\n```\n"
	plan := PlanMath(strings.Repeat(block, 6))
	if len(plan.Images) != MaxFormulas || strings.Count(plan.Text, "fallback") != 6 {
		t.Fatal("image cap discarded a text fallback")
	}
}

func TestMathPlanRequiresFallbackAndBoundsExpressions(t *testing.T) {
	invalid := "```math\nlatex: x\n```\n"
	if plan := PlanMath(invalid); plan.Text != invalid || len(plan.Images) != 0 {
		t.Fatal("formula without a fallback must remain intact")
	}
	block := "```math\nlatex: " + strings.Repeat("x", MaxFormulaBytes+1) + "\ntext: fallback\nimage: true\n```\n"
	if plan := PlanMath(block); plan.Text != "fallback\n" || len(plan.Images) != 0 {
		t.Fatal("oversized expression did not fall back to text")
	}
}

func TestStudyCardLeavesIncompleteAndUnrelatedBlocksIntact(t *testing.T) {
	for _, reply := range []string{"plain reply", "```latex\nx\n```", "```study-card\nTitle\nQuestion\nOne | example\nSummary\n```", "```study-card\nTitle\nQuestion\nOne | example\nMalformed\nSummary\n```"} {
		text, card := PlanStudyCard(reply)
		if text != reply || card != nil {
			t.Fatal("altered text without a complete study card")
		}
	}
}

func TestStudyLayoutsKeepTheirMeaningInText(t *testing.T) {
	for _, tc := range []struct{ layout, rows, caption string }{
		{"comparison", "Mitosis | Meiosis\nDivisions | One | Two\nRole | Growth | Reproduction", "Divisions — Mitosis: One / Meiosis: Two"},
		{"decision", "Yes | All items?\nNo | Group\nYes > Yes | Permutation\nYes > No | Arrangement", "Yes > No — Arrangement"},
		{"sequence", "Prophase | Condensation\nMetaphase | Alignment", "Metaphase — Alignment"},
		{"solution", "Given | Speed\nResult | Distance | d=vt", "Result — Distance (`d=vt`)"},
	} {
		input := "```study-card " + tc.layout + "\nTitle\nQuestion\n" + tc.rows + "\nTakeaway\n```"
		caption, card := PlanStudyCard(input)
		if card == nil || card.Layout != tc.layout || !strings.Contains(caption, tc.caption) || strings.Contains(caption, "```") {
			t.Fatalf("%s: %q", tc.layout, caption)
		}
	}
}

func TestDecisionCardKeepsFormulasOnlyInTheCaption(t *testing.T) {
	input := "```study-card decision\nTitle\nQuestion\nYes | All\nNo | Some | C(n,p)\nTakeaway\n```"
	caption, card := PlanStudyCard(input)
	if card == nil || card.Options[1].Latex != "" || !strings.Contains(caption, "C(n,p)") || strings.Contains(caption, "```") {
		t.Fatalf("a formula must not cost the decision card: %q", caption)
	}
}

func TestDiscordLearnsTheStudyCardFence(t *testing.T) {
	for _, locale := range []string{"en", "pt"} {
		if !strings.Contains(CapabilityContext("discord", locale), "study-card decision") {
			t.Fatal("Discord is not told how to emit a study card", locale)
		}
	}
}
