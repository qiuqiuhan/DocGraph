package chunker

import (
	"strings"
	"unicode/utf8"

	"docgraph/internal/parser"
)

// Chunk 是切片结果，字段与 document_chunks 对齐。
type Chunk struct {
	OrderIndex   int
	SectionTitle string
	SectionPath  string
	Level        int
	PageNo       int
	CharStart    int
	CharEnd      int
	Content      string
}

type Options struct {
	MaxRunes int // 单片上限，默认 1200
	Overlap  int // 相邻切片重叠字数，默认 100
	HardMax  int // 单段兜底硬上限，默认 2000
}

func DefaultOptions() Options {
	return Options{MaxRunes: 1200, Overlap: 100, HardMax: 2000}
}

// Build 把解析得到的块序列切分为有序切片：
// 标题块单独成片（便于溯源到章节标题），正文按段落累计，超过上限时断开并保留重叠。
func Build(blocks []parser.Block, opt Options) []Chunk {
	if opt.MaxRunes <= 0 {
		opt = DefaultOptions()
	}

	var (
		out      []Chunk
		path     []string
		section  string
		curPage  int
		buf      []string
		bufStart int   // 当前缓冲区起始字符偏移
		pos      int   // 全文游标（字符数）
		prevTail string // 上一片尾部，用于重叠
	)

	emit := func(text string, level int, title, sectionPath string, page, start int) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		c := Chunk{
			OrderIndex:   len(out),
			SectionTitle: title,
			SectionPath:  sectionPath,
			Level:        level,
			PageNo:       page,
			CharStart:    start,
			CharEnd:      start + utf8.RuneCountInString(text),
			Content:      text,
		}
		out = append(out, c)
		if utf8.RuneCountInString(text) > opt.Overlap {
			prevTail = string([]rune(text)[utf8.RuneCountInString(text)-opt.Overlap:])
		} else {
			prevTail = text
		}
	}

	flush := func() {
		if len(buf) == 0 {
			return
		}
		sectionPath := strings.Join(path, " > ")
		var group []string
		groupRunes := 0
		groupStart := bufStart
		sentRunes := 0

		emitGroup := func() {
			if len(group) == 0 {
				return
			}
			body := strings.Join(group, "\n")
			bodyRunes := utf8.RuneCountInString(body)
			display := body
			if prevTail != "" && sentRunes > 0 {
				display = prevTail + "\n" + body
			}
			emit(display, 0, section, sectionPath, curPage, groupStart)
			sentRunes += bodyRunes
			group = nil
			groupRunes = 0
			groupStart = bufStart + sentRunes + 1
		}

		for _, p := range buf {
			pRunes := utf8.RuneCountInString(p)
			// +len(group) 计入段落间换行符，避免叠加后溢出
			if groupRunes > 0 && groupRunes+pRunes+len(group) > opt.MaxRunes {
				emitGroup()
			}
			if pRunes > opt.MaxRunes {
				// 单段就超过上限：按句子切成独立切片，片间保留重叠
				for i, piece := range splitSentences(p, opt.MaxRunes) {
					body := piece
					if i > 0 && prevTail != "" {
						body = prevTail + "\n" + piece
					}
					emit(body, 0, section, sectionPath, curPage, groupStart)
					n := utf8.RuneCountInString(piece)
					groupStart += n + 1
					sentRunes += n
				}
				continue
			}
			group = append(group, p)
			groupRunes += pRunes
		}
		emitGroup()
		buf = buf[:0]
		bufStart = pos
	}

	for _, b := range blocks {
		if b.Level > 0 {
			flush()
			// 维护章节路径栈
			for len(path) < b.Level-1 {
				path = append(path, "")
			}
			path = path[:b.Level-1]
			path = append(path, b.Title)
			section = b.Title
			if b.Page > 0 {
				curPage = b.Page
			}
			emit(b.Text, b.Level, b.Title, strings.Join(path, " > "), curPage, pos)
			pos += utf8.RuneCountInString(b.Text) + 1
			continue
		}
		if b.Page > 0 {
			curPage = b.Page
		}
		if len(buf) == 0 {
			bufStart = pos
		}
		buf = append(buf, b.Text)
		pos += utf8.RuneCountInString(b.Text) + 1
	}
	flush()
	return out
}

// splitSentences 在句末标点处切分超长段落。
func splitSentences(text string, limit int) []string {
	runes := []rune(text)
	var out []string
	start := 0
	for start < len(runes) {
		end := start + limit
		if end >= len(runes) {
			end = len(runes)
		} else {
			for i := end; i > start+limit/2; i-- {
				if isSentenceEnd(runes[i-1]) {
					end = i
					break
				}
			}
		}
		out = append(out, strings.TrimSpace(string(runes[start:end])))
		start = end
	}
	return out
}

func isSentenceEnd(r rune) bool {
	switch r {
	case '。', '！', '？', '；', '.', '!', '?', ';', '\n':
		return true
	}
	return false
}