package api

import "github.com/gin-gonic/gin"

// 业务错误码（与 docs/01-技术方案-V1.1.md §4.2 对应）
const (
	CodeOK              = 0
	CodeBadRequest      = 1001
	CodeNotFound        = 1002
	CodeDuplicate       = 1003
	CodeActiveJob       = 1004
	CodeTooLarge        = 1005
	CodeUnsupportedFmt  = 1006
	CodeNoTextLayer     = 1007
	CodeModelConfig     = 2001
	CodeModelAuth       = 2002
	CodeModelTimeout    = 2003
	CodeModelBadJSON    = 2004
	CodeSchemaInvalid   = 2005
	CodeVersionLocked   = 3001
	CodeVersionConflict = 3002
	CodeInternal        = 9001
	CodeNotImplemented  = 9010
)

type envelope struct {
	Code int    `json:"code"`
	Msg  string `json:"msg"`
	Data any    `json:"data,omitempty"`
}

func ok(c *gin.Context, data any) {
	c.JSON(200, envelope{Code: CodeOK, Msg: "ok", Data: data})
}

func fail(c *gin.Context, httpStatus, code int, msg string) {
	c.JSON(httpStatus, envelope{Code: code, Msg: msg})
}

func failData(c *gin.Context, httpStatus, code int, msg string, data any) {
	c.JSON(httpStatus, envelope{Code: code, Msg: msg, Data: data})
}
