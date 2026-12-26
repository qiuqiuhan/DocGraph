package parser

import (
	"encoding/xml"
	"io"
	"os"
	"regexp"
	"strings"
)

var (
	reMdHeading = regexp.MustCompile(`^(#{1,6})\s+(.*\S)\s*$`)
	reMdFence   = regexp.MustCompile("^\\s*(```|~~~)")
)

// parseTxt 按行解析，用编号规则识别标题。
func parseTxt(path string) (*Parsed, error) {
	text, err := readFileText(path)
	if err != nil {
		return nil, err
	}
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")

	p := &Parsed{}
	var buf []string
	flush := func() {
		body := strings.TrimSpace(strings.Join(buf, "\n"))
		if body != "" {
			p.Blocks = append(p.Blocks, Block{Text: body})
		}
		buf = buf[:0]
	}

	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			flush()
			continue
		}
		if level := detectHeading(trimmed); level > 0 {
			flush()
			p.Blocks = append(p.Blocks, Block{Level: level, Title: trimmed, Text: trimmed})
			continue
		}
		buf = append(buf, trimmed)
	}
	flush()

	if p.Title == "" && len(p.Blocks) > 0 {
		p.Title = firstLine(strings.TrimSpace(text))
	}
	return p, nil
}

// parseMarkdown 识别 ATX 标题（# 到 ######），并跳过代码块内的 # 行。
func parseMarkdown(path string) (*Parsed, error) {
	text, err := readFileText(path)
	if err != nil {
		return nil, err
	}
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")

	p := &Parsed{}
	var buf []string
	inFence := false
	flush := func() {
		body := strings.TrimSpace(strings.Join(buf, "\n"))
		if body != "" {
			p.Blocks = append(p.Blocks, Block{Text: body})
		}
		buf = buf[:0]
	}

	for _, line := range lines {
		if reMdFence.MatchString(line) {
			inFence = !inFence
			buf = append(buf, line)
			continue
		}
		if !inFence {
			if m := reMdHeading.FindStringSubmatch(line); m != nil {
				flush()
				level := len(m[1])
				title := strings.TrimSpace(m[2])
				p.Blocks = append(p.Blocks, Block{Level: level, Title: title, Text: title})
				continue
			}
		}
		if strings.TrimSpace(line) == "" {
			flush()
			continue
		}
		buf = append(buf, line)
	}
	flush()

	if len(p.Blocks) > 0 && p.Blocks[0].Level > 0 {
		p.Title = p.Blocks[0].Title
	} else if p.Title == "" {
		p.Title = firstLine(text)
	}
	return p, nil
}

func firstLine(s string) string {
	for _, line := range strings.Split(s, "\n") {
		if t := strings.TrimSpace(line); t != "" {
			if len([]rune(t)) > 60 {
				return string([]rune(t)[:60])
			}
			return t
		}
	}
	return ""
}

// ---- DOCX ----

type docxParagraph struct {
	style string
	text  strings.Builder
}

var (
	reHeadingStyle = regexp.MustCompile(`(?i)^(?:heading|标题)\s*(\d)$`)
)

// parseDocx 直接解包 word/document.xml，按段落聚合文本。
// 表格内的段落同样是 w:p，会被平铺进正文（V1.1 不做表格还原）。
func parseDocx(path string) (*Parsed, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	docXML, err := readZipEntry(f, "word/document.xml")
	if err != nil {
		return nil, err
	}

	p := &Parsed{}
	var buf []string
	flush := func() {
		body := strings.TrimSpace(strings.Join(buf, "\n"))
		if body != "" {
			p.Blocks = append(p.Blocks, Block{Text: body})
		}
		buf = buf[:0]
	}

	dec := xml.NewDecoder(strings.NewReader(docXML))
	var cur *docxParagraph
	var outlineLvl int
	inText := false

	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "p":
				cur = &docxParagraph{}
				outlineLvl = 0
			case "t":
				inText = true
			case "br":
				if cur != nil {
					cur.text.WriteString("\n")
				}
			case "tab":
				if cur != nil {
					cur.text.WriteString("\t")
				}
			case "pStyle":
				if cur != nil {
					if v := attr(t, "val"); v != "" {
						cur.style = v
					}
				}
			case "outlineLvl":
				if cur != nil {
					if v := attr(t, "val"); v != "" {
						outlineLvl = atoiSafe(v) + 1
					}
				}
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "t":
				inText = false
			case "p":
				if cur != nil {
					text := strings.TrimSpace(cur.text.String())
					if text == "" {
						flush()
						cur = nil
						continue
					}
					level := 0
					if outlineLvl > 0 && outlineLvl <= 6 {
						level = outlineLvl
					} else if m := reHeadingStyle.FindStringSubmatch(cur.style); m != nil {
						level = atoiSafe(m[1])
					} else {
						level = detectHeading(text)
					}
					if level > 0 {
						flush()
						p.Blocks = append(p.Blocks, Block{Level: level, Title: text, Text: text})
					} else {
						buf = append(buf, text)
					}
					cur = nil
				}
			}
		case xml.CharData:
			if inText && cur != nil {
				cur.text.WriteString(string(t))
			}
		}
	}
	flush()

	for _, b := range p.Blocks {
		if b.Level == 1 {
			p.Title = b.Title
			break
		}
	}
	if p.Title == "" {
		p.Title = strings.TrimSuffix(fileBase(path), ".docx")
	}
	return p, nil
}

func attr(e xml.StartElement, name string) string {
	for _, a := range e.Attr {
		if a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

func fileBase(p string) string {
	p = strings.ReplaceAll(p, "\\", "/")
	if i := strings.LastIndex(p, "/"); i >= 0 {
		return p[i+1:]
	}
	return p
}