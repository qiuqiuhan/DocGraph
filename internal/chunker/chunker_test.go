package chunker

import (
	"strings"
	"testing"
	"unicode/utf8"

	"docgraph/internal/parser"
)

func repeat(s string, n int) string { return strings.Repeat(s, n) }

func TestBuildRespectsMaxRunes(t *testing.T) {
	long := repeat("这是一个很长的需求描述句子，用于验证切片上限是否生效。", 60) // 约 1500 字，无分段
	blocks := []parser.Block{
		{Level: 1, Title: "第一章", Text: "第一章"},
		{Text: long},
		{Text: "第二段落内容比较短。"},
	}
	opt := DefaultOptions()
	chunks := Build(blocks, opt)
	if len(chunks) < 2 {
		t.Fatalf("期望切成多片，实际 %d 片", len(chunks))
	}
	for _, c := range chunks {
		n := utf8.RuneCountInString(c.Content)
		if n > opt.MaxRunes+opt.Overlap+1 {
			t.Fatalf("切片 %d 长度 %d 超过上限 %d", c.OrderIndex, n, opt.MaxRunes+opt.Overlap)
		}
	}
}

func TestBuildSectionPath(t *testing.T) {
	blocks := []parser.Block{
		{Level: 1, Title: "1 概述", Text: "1 概述"},
		{Level: 2, Title: "1.1 背景", Text: "1.1 背景"},
		{Text: "背景正文。"},
		{Level: 2, Title: "1.2 目标", Text: "1.2 目标"},
		{Text: "目标正文。"},
	}
	chunks := Build(blocks, DefaultOptions())
	last := chunks[len(chunks)-1]
	if last.SectionPath != "1 概述 > 1.2 目标" {
		t.Fatalf("章节路径错误: %q", last.SectionPath)
	}
	if last.Level != 0 {
		t.Fatalf("正文切片 level 应为 0，实际 %d", last.Level)
	}
}

func TestBuildOverlap(t *testing.T) {
	long := repeat("甲。", 800)
	chunks := Build([]parser.Block{{Text: long}}, DefaultOptions())
	if len(chunks) < 2 {
		t.Fatalf("应切成多片")
	}
	tail := chunks[0].Content
	runes := []rune(tail)
	expectTail := string(runes[len(runes)-DefaultOptions().Overlap:])
	if !strings.HasPrefix(chunks[1].Content, expectTail) {
		t.Fatalf("第二片未包含上一片的 %d 字重叠", DefaultOptions().Overlap)
	}
}