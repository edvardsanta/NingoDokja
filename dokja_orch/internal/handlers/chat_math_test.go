package handlers

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/png"
	"strings"
	"testing"

	chat "read_books/dokja_domain/dokja_chat"
	"read_books/internal/core"
)

type mathGenerator struct {
	fakeChatGenerator
	data      []byte
	renderErr error
	renders   int
}

type reasonedMathGenerator struct {
	*reasoningGenerator
	data        []byte
	expressions []string
}

func (g *reasonedMathGenerator) RenderMath(_ context.Context, expression string) ([]byte, error) {
	g.expressions = append(g.expressions, expression)
	return g.data, nil
}

func TestReasonedSimpleFormulaReachesDiscordAsPNG(t *testing.T) {
	var imageData bytes.Buffer
	if err := png.Encode(&imageData, image.NewRGBA(image.Rect(0, 0, 16, 16))); err != nil {
		t.Fatal(err)
	}
	g := &reasonedMathGenerator{
		reasoningGenerator: newReasoningGenerator(t, "```math\nlatex: 2+2=4\ntext: 2 + 2 = 4\n```\n"),
		data:               imageData.Bytes(),
	}
	result, err := NewChatDomainHandler(g).Handle(t.Context(), chatEvent("2 + 2?"), chatStep)
	if err != nil {
		t.Fatal(err)
	}
	attachments, _ := result["attachments"].([]chat.Attachment)
	if g.tasks != 1 || g.normal != 0 || len(g.expressions) != 1 || g.expressions[0] != "2+2=4" || len(attachments) != 1 || attachments[0].ContentType != "image/png" || result["reply"] != "2 + 2 = 4\n" {
		t.Fatal("reasoned formula bypassed PNG presentation")
	}
}

func (g *mathGenerator) RenderMath(context.Context, string) ([]byte, error) {
	g.renders++
	return g.data, g.renderErr
}

func TestChatMathDeliversImageOrReadableFallback(t *testing.T) {
	var pngData bytes.Buffer
	png.Encode(&pngData, image.NewRGBA(image.Rect(0, 0, 16, 16)))
	for _, renderErr := range []error{nil, errors.New("renderer unavailable")} {
		generator := &mathGenerator{fakeChatGenerator: fakeChatGenerator{result: map[string]any{"reply": "```math\nlatex: \\frac{x}{2}\ntext: x / 2\n```\n"}}, data: pngData.Bytes(), renderErr: renderErr}
		result, err := NewChatDomainHandler(generator).Handle(context.Background(), chatEvent("Show a formula image"), chatStep)
		if err != nil {
			t.Fatal(err)
		}
		if result["reply"] != "x / 2\n" {
			t.Fatalf("lost fallback: %#v", result["reply"])
		}
		attachments, _ := result["attachments"].([]chat.Attachment)
		wantAttachments := 0
		if renderErr == nil {
			wantAttachments = 1
		}
		if len(attachments) != wantAttachments || generator.renders != 1 {
			t.Fatal("unexpected rendering result")
		}
		if renderErr != nil && result["notice"] != "chat.math_render_failed" {
			t.Fatal("renderer failure was hidden")
		}
		if renderErr == nil && result["notice"] == "chat.math_render_failed" {
			t.Fatal("successful rendering reported a failure")
		}
	}
}

func TestChatMathDoesNotInterpretOtherInterfaces(t *testing.T) {
	generator := &mathGenerator{}
	event := chatEvent("formula")
	event.Source = core.SourceDesktop
	input := "```math\nlatex: x\ntext: x\n```"
	presentation := NewChatDomainHandler(generator).presentMath(context.Background(), event, input)
	if presentation.text != input || len(presentation.attachments) != 0 || presentation.failed || generator.renders != 0 {
		t.Fatal("Discord presentation leaked to another interface")
	}
}

func TestMathFallbackReportsMissingRendererAndInvalidPNG(t *testing.T) {
	block := "```math\nlatex: x\ntext: x\n```\n"
	for _, generator := range []ChatGenerator{
		&fakeChatGenerator{result: map[string]any{"reply": block}},
		&mathGenerator{fakeChatGenerator: fakeChatGenerator{result: map[string]any{"reply": block}}, data: []byte("invalid PNG")},
	} {
		event := chatEvent("Show a formula image")
		event.Context = map[string]any{"force_new_session": true}
		result, err := NewChatDomainHandler(generator).Handle(context.Background(), event, chatStep)
		if err != nil {
			t.Fatal(err)
		}
		if result["notice"] != "chat.math_render_failed" || result["reply"] != "x\n" || result["attachments"] != nil {
			t.Fatalf("image failure was hidden or discarded text: %#v", result)
		}
	}
}

type studyGenerator struct {
	fakeChatGenerator
	card chat.StudyCard
	data []byte
}

func (g *studyGenerator) RenderStudyCard(_ context.Context, card chat.StudyCard) ([]byte, error) {
	g.card = card
	return g.data, nil
}

func TestWhatsAppStudyCardDeliveryAndFallback(t *testing.T) {
	block := "```study-card\nCounting\nDoes order matter?\nPermutation | Arrange all | n!\nCombination | Pick a group\nCheck whether items repeat.\n```"
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 1080, 900))); err != nil {
		t.Fatal(err)
	}
	for _, valid := range []bool{true, false} {
		g := &studyGenerator{fakeChatGenerator: fakeChatGenerator{result: map[string]any{"reply": block}}}
		if valid {
			g.data = picture.Bytes()
		}
		event := chatEvent("Send a visual summary of counting")
		event.Source = core.SourceWhatsApp
		result, err := NewChatDomainHandler(g).Handle(t.Context(), event, chatStep)
		if err != nil {
			t.Fatal(err)
		}
		if len(g.card.Options) != 2 || g.card.Options[0].Latex != "n!" {
			t.Fatal("lost study options")
		}
		want := "Counting\n\nDoes order matter?\n\nPermutation — Arrange all (`n!`)\n\nCombination — Pick a group\n\nCheck whether items repeat.\n"
		if valid {
			// The image carries the explanations; the message only names it.
			want = "Counting\n"
		}
		if result["reply"] != want {
			t.Errorf("unexpected caption: %q", result["reply"])
		}
		images, _ := result["attachments"].([]chat.Attachment)
		if valid && (len(images) != 1 || images[0].Filename != "study-card.png" || images[0].DataB64 == "") {
			t.Fatal("missing study image")
		}
		if !valid && (len(images) != 0 || result["notice"] != "chat.math_render_failed") {
			t.Fatal("missing fallback")
		}
	}
}

func TestSelfChatStudyCardReplaysAndOpensFromDesktop(t *testing.T) {
	block := "Intro\n```study-card\nCell division\nWhich process?\nMitosis | Growth\nMeiosis | Gamete formation\nRemember the division count.\n```"
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 1080, 900))); err != nil {
		t.Fatal(err)
	}
	model := &studyGenerator{fakeChatGenerator: fakeChatGenerator{result: map[string]any{"reply": block}}, data: picture.Bytes()}
	archive := archiveFor(t)
	handler := NewChatDomainHandler(model).WithArchive(archive)
	event := whatsappTurn("Show a study card", "MSG1", true)
	var card chat.Attachment
	for _, replay := range []bool{false, true} {
		response, err := handler.Handle(t.Context(), event, archiveStep)
		if err != nil {
			t.Fatal(err)
		}
		if response["reply"] == block || (response["replayed"] == true) != replay {
			t.Fatal("raw or unexpected replay", response["reply"])
		}
		images, _ := response["attachments"].([]chat.Attachment)
		if len(images) != 1 {
			t.Fatal("missing card")
		}
		card = images[0]
	}
	id := listed(t, archive)[0].ID
	reader := NewConversationDomainHandler(archive).WithStudyCards(model)
	read, err := ask(t, reader, core.SourceDesktop, "conversation.read", map[string]any{"conversation_id": id})
	if err != nil {
		t.Fatal(err)
	}
	view := read["turns"].([]map[string]any)[0]
	if view["study_card_title"] != "Cell division" || view["reply"] == block {
		t.Fatal("card was not projected for Talk")
	}
	result, err := ask(t, reader, core.SourceDesktop, "conversation.study_card", map[string]any{"conversation_id": id, "seq": float64(1)})
	if err != nil || result["png"] != card.DataB64 {
		t.Fatal("desktop missed the archived PNG", err)
	}
}

type cardGenerator struct {
	fakeChatGenerator
	data []byte
}

func (g *cardGenerator) RenderStudyCard(context.Context, chat.StudyCard) ([]byte, error) {
	return g.data, nil
}

func TestStudyCardReachesDiscordAsPNG(t *testing.T) {
	var imageData bytes.Buffer
	if err := png.Encode(&imageData, image.NewRGBA(image.Rect(0, 0, 1080, 600))); err != nil {
		t.Fatal(err)
	}
	generator := &cardGenerator{
		fakeChatGenerator: fakeChatGenerator{result: map[string]any{"reply": "```study-card\nTitle\nQuestion\nA | first\nB | second\nTakeaway\n```\n```math\nlatex: n!\ntext: n factorial\n```\n"}},
		data:              imageData.Bytes(),
	}
	result, err := NewChatDomainHandler(generator).Handle(t.Context(), chatEvent("visual summary"), chatStep)
	if err != nil {
		t.Fatal(err)
	}
	attachments, _ := result["attachments"].([]chat.Attachment)
	reply, _ := result["reply"].(string)
	if len(attachments) != 1 || attachments[0].Filename != "study-card.png" || strings.Contains(reply, "```") || !strings.Contains(reply, "n factorial") || !strings.Contains(reply, "Title") || strings.Contains(reply, "first") {
		t.Fatalf("Discord lost the study card: %q", reply)
	}
}
