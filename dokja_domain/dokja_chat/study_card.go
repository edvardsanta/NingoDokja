package chat

import (
	"regexp"
	"strings"
)

// StudyCard is one branching visual summary with a plain-text equivalent.
type StudyCard struct {
	Title    string        `json:"title"`
	Question string        `json:"question"`
	Options  []StudyOption `json:"options"`
	Takeaway string        `json:"takeaway"`
}

type StudyOption struct {
	Heading string `json:"heading"`
	Body    string `json:"body"`
	Latex   string `json:"latex,omitempty"`
}

var studyBlock = regexp.MustCompile("(?ms)^```study-card\\r?\\n(.*?)^```[ \\t]*(?:\\r?\\n|$)")

// PlanStudyCard recognizes one complete card and preserves surrounding prose.
func PlanStudyCard(reply string) (string, *StudyCard) {
	m := studyBlock.FindStringSubmatchIndex(reply)
	if m == nil || m[3]-m[2] > 4096 {
		return reply, nil
	}
	lines := strings.Split(strings.TrimSpace(reply[m[2]:m[3]]), "\n")
	if len(lines) < 5 || len(lines) > 7 {
		return reply, nil
	}
	for i := range lines {
		lines[i] = strings.TrimSpace(lines[i])
		if lines[i] == "" {
			return reply, nil
		}
	}
	card := &StudyCard{Title: lines[0], Question: lines[1], Takeaway: lines[len(lines)-1]}
	fallback := []string{card.Title, card.Question}
	for _, line := range lines[2 : len(lines)-1] {
		fields := strings.SplitN(line, " | ", 3)
		if len(fields) < 2 {
			return reply, nil
		}
		option := StudyOption{Heading: strings.TrimSpace(fields[0]), Body: strings.TrimSpace(fields[1])}
		if option.Heading == "" || option.Body == "" {
			return reply, nil
		}
		detail := option.Heading + " — " + option.Body
		if len(fields) == 3 {
			option.Latex = strings.TrimSpace(fields[2])
			detail += " (" + option.Latex + ")"
		}
		card.Options = append(card.Options, option)
		fallback = append(fallback, detail)
	}
	fallback = append(fallback, card.Takeaway)
	return reply[:m[0]] + strings.Join(fallback, "\n\n") + "\n" + reply[m[1]:], card
}
