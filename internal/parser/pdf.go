package parser

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/ledongthuc/pdf"
)

// parsePDF 逐页提取文本，页码可精确还原。
// ledongthuc/pdf 对缺少 ToUnicode 的中文 PDF 可能返回空或乱码，
// 这种情况统一按「无文本层」处理，不做 OCR。
func parsePDF(path string) (p *Parsed, err error) {
	defer func() {
		if r := recover(); r != nil {
			p = nil
			err = fmt.Errorf("pdf 解析异常: %v", r)
		}
	}()

	f, r, openErr := pdf.Open(path)
	if openErr != nil {
		return nil, openErr
	}
	defer f.Close()

	p = &Parsed{PageCount: r.NumPage()}
	if p.PageCount == 0 {
		return nil, ErrNoTextLayer
	}

	var buf []string
	page := 0
	flush := func() {
		body := strings.TrimSpace(strings.Join(buf, "\n"))
		if body != "" {
			p.Blocks = append(p.Blocks, Block{Text: body, Page: page})
		}
		buf = buf[:0]
	}

	var whole strings.Builder
	for i := 1; i <= r.NumPage(); i++ {
		pageObj := r.Page(i)
		text, perr := pageObj.GetPlainText(nil)
		if perr != nil {
			continue
		}
		whole.WriteString(text)
		if page != i {
			flush()
			page = i
		}
		lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
		for _, line := range lines {
			trimmed := strings.TrimSpace(line)
			if trimmed == "" {
				flush()
				continue
			}
			// 单独成行的页码噪声
			if n, convErr := strconv.Atoi(trimmed); convErr == nil && n == i {
				continue
			}
			if level := detectHeading(trimmed); level > 0 {
				flush()
				p.Blocks = append(p.Blocks, Block{Level: level, Title: trimmed, Text: trimmed, Page: page})
				continue
			}
			buf = append(buf, trimmed)
		}
	}
	flush()

	// 只要整份 PDF 抽得出 20 个字就认为有文本层（之前的 200 字阈值会把
	// 表格型、短页数需求文档直接误判成扫描件）；真扫描件一个字都抽不出来。
	if strings.TrimSpace(whole.String()) == "" || len([]rune(strings.TrimSpace(whole.String()))) < 20 {
		return nil, ErrNoTextLayer
	}

	for _, b := range p.Blocks {
		if b.Level == 1 && b.Title != "" {
			p.Title = b.Title
			break
		}
	}
	if p.Title == "" {
		p.Title = strings.TrimSuffix(fileBase(path), ".pdf")
	}
	return p, nil
}