package parser

import (
	"archive/zip"
	"io"
	"os"
)

// readZipEntry 读取 docx 包内的指定文件内容。
func readZipEntry(f *os.File, name string) (string, error) {
	st, err := f.Stat()
	if err != nil {
		return "", err
	}
	zr, err := zip.NewReader(f, st.Size())
	if err != nil {
		return "", err
	}
	for _, file := range zr.File {
		if file.Name != name {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			return "", err
		}
		defer rc.Close()
		b, err := io.ReadAll(rc)
		if err != nil {
			return "", err
		}
		return string(b), nil
	}
	return "", ErrUnsupported
}