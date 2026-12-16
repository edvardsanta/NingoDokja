package chat

import (
	"regexp"
	"strings"
)

// StudyCard is one branching visual summary with a plain-text equivalent.
type StudyCard struct {
	Layout   string        `json:"layout,omitempty"`
	Columns  []string      `json:"columns,omitempty"`
	Title    string        `json:"title"`
	Question string        `json:"question"`
	Options  []StudyOption `json:"options"`
	Takeaway string        `json:"takeaway"`
	// Brief replaces the readable caption once the image exists: it repeats none of it.
	Brief string `json:"-"`
}

type StudyOption struct {
	Heading string `json:"heading"`
	Body    string `json:"body"`
	Other   string `json:"other,omitempty"`
	Latex   string `json:"latex,omitempty"`
}

var studyBlock = regexp.MustCompile("(?ms)^```study-card(?: (comparison|decision|sequence|solution))?\\r?\\n(.*?)^```[ \\t]*(?:\\r?\\n|$)")

// PlanStudyCard recognizes one complete card and preserves surrounding prose.
func PlanStudyCard(reply string) (string, *StudyCard) {
	m := studyBlock.FindStringSubmatchIndex(reply)
	if m == nil || m[5]-m[4] > 4096 {
		return reply, nil
	}
	lines := strings.Split(strings.TrimSpace(reply[m[4]:m[5]]), "\n")
	layout := ""
	if m[2] >= 0 {
		layout = reply[m[2]:m[3]]
	}
	maxLines := 7
	if layout == "comparison" {
		maxLines++
	}
	if layout == "decision" {
		maxLines = 9
	}
	if len(lines) < 5 || len(lines) > maxLines {
		return reply, nil
	}
	for i := range lines {
		lines[i] = strings.TrimSpace(lines[i])
		if lines[i] == "" {
			return reply, nil
		}
	}
	card := &StudyCard{Layout: layout, Title: lines[0], Question: lines[1], Takeaway: lines[len(lines)-1]}
	fallback := []string{card.Title, card.Question}
	rows := lines[2 : len(lines)-1]
	if layout == "comparison" {
		card.Columns = strings.Split(rows[0], " | ")
		if len(card.Columns) != 2 || len(rows) < 3 || strings.TrimSpace(card.Columns[0]) == "" || strings.TrimSpace(card.Columns[1]) == "" {
			return reply, nil
		}
		rows = rows[1:]
	}
	for _, line := range rows {
		fields := strings.SplitN(line, " | ", 3)
		if len(fields) < 2 {
			return reply, nil
		}
		option := StudyOption{Heading: strings.TrimSpace(fields[0]), Body: strings.TrimSpace(fields[1])}
		if option.Heading == "" || option.Body == "" {
			return reply, nil
		}
		detail := option.Heading + " — " + option.Body
		if layout == "comparison" {
			if len(fields) != 3 || strings.TrimSpace(fields[2]) == "" {
				return reply, nil
			}
			option.Other = strings.TrimSpace(fields[2])
			detail = option.Heading + " — " + card.Columns[0] + ": " + option.Body + " / " + card.Columns[1] + ": " + option.Other
		} else if len(fields) == 3 {
			latex := strings.TrimSpace(fields[2])
			// Code formatting keeps interfaces from reading LaTeX as markup.
			detail += " (`" + strings.ReplaceAll(latex, "`", "'") + "`)"
			// The renderer draws no formulas on decision branches; the caption keeps them.
			if layout != "decision" {
				option.Latex = latex
			}
		}
		card.Options = append(card.Options, option)
		fallback = append(fallback, detail)
	}
	fallback = append(fallback, card.Takeaway)
	card.Brief = reply[:m[0]] + card.Title + "\n" + reply[m[1]:]
	return reply[:m[0]] + strings.Join(fallback, "\n\n") + "\n" + reply[m[1]:], card
}
