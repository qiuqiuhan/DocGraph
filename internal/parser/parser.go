package parser

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
)

var (
	ErrUnsupported = errors.New("unsupported format")
	ErrNoTextLayer = errors.New("no text layer")
	// ErrEmptyText 表示文件能打开、也有文本层，但正文是空的（空 txt、只有空白的 md 等）。
	// 和「扫描件没有文本层」是两回事，报错文案不能混。
	ErrEmptyText = errors.New("empty text")
)

// Block 是解析后的统一文本单元：Level>0 表示标题块，Level=0 表示正文段落。
type Block struct {
	Level int
	Title string
	Page  int // 0 表示未知（DOCX/TXT/MD 无可靠页码）
	Text  string
}

type Parsed struct {
	Title     string
	Blocks    []Block
	PageCount int
	CharCount int
}

func (p *Parsed) PlainText() string {
	var b strings.Builder
	for i, blk := range p.Blocks {
		if i > 0 {
			b.WriteByte('\n')
		}
		b.WriteString(blk.Text)
	}
	return b.String()
}

// Parse 按扩展名分发到具体解析器。
func Parse(path string) (*Parsed, error) {
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(path), "."))
	var (
		p   *Parsed
		err error
	)
	switch ext {
	case "txt":
		p, err = parseTxt(path)
	case "md", "markdown":
		p, err = parseMarkdown(path)
	case "docx":
		p, err = parseDocx(path)
	case "pdf":
		p, err = parsePDF(path)
	default:
		return nil, ErrUnsupported
	}
	if err != nil {
		return nil, err
	}
	p.CharCount = utf8.RuneCountInString(p.PlainText())
	if p.CharCount == 0 {
		// 解析器成功读到了文件，但正文一个字都没有 —— 这是「空文档」，不是扫描件
		return nil, ErrEmptyText
	}
	return p, nil
}

var (
	reChapter  = regexp.MustCompile(`^第[一二三四五六七八九十百零〇]{1,4}[章篇部]`)
	reNumbered = regexp.MustCompile(`^(\d{1,2}(?:\.\d{1,2}){0,2})[\s、.．]{1,2}\S`)
	reCnNum    = regexp.MustCompile(`^[一二三四五六七八九十]{1,3}、\s*\S`)
	reParenCn  = regexp.MustCompile(`^[（(][一二三四五六七八九十]{1,3}[）)]\s*\S`)
)

// detectHeading 用编号规则推断标题层级，识别不出返回 0。
func detectHeading(line string) int {
	line = strings.TrimSpace(line)
	if line == "" {
		return 0
	}
	if len([]rune(line)) > 60 {
		return 0
	}
	if reChapter.MatchString(line) {
		return 1
	}
	if m := reNumbered.FindStringSubmatch(line); m != nil {
		level := strings.Count(m[1], ".") + 1
		if level > 3 {
			level = 3
		}
		return level
	}
	if reCnNum.MatchString(line) {
		return 2
	}
	if reParenCn.MatchString(line) {
		return 3
	}
	return 0
}

// decodeText 优先 UTF-8，非法时按 GB18030 解码（中文 TXT 常见）。
func decodeText(raw []byte) string {
	s := strings.TrimPrefix(string(raw), "\ufeff")
	if utf8.ValidString(s) {
		return s
	}
	decoded, err := simplifiedchinese.GB18030.NewDecoder().Bytes([]byte(s))
	if err != nil || !utf8.ValidString(string(decoded)) {
		return s // 兜底：原样返回，由下游判定为低质量文本
	}
	return string(decoded)
}

func readFileText(path string) (string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return decodeText(raw), nil
}

func atoiSafe(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		return 0
	}
	return n
}