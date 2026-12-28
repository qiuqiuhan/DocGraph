package api

import (
	"io/fs"
	"log"
	"mime"
	"net/http"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"docgraph/internal/app"
)

type Handler struct {
	App     *app.App
	Version string
}

func NewRouter(h *Handler, webFS fs.FS) *gin.Engine {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(gin.Recovery(), requestLogger())

	g := r.Group("/api")
	g.GET("/health", h.Health)
	g.GET("/settings", h.GetSettings)
	g.PUT("/settings", h.PutSettings)
	g.POST("/settings/test", h.TestSettings)
	g.GET("/settings/models", h.ListModels)

	g.POST("/documents", h.UploadDocument)
	g.GET("/documents", h.ListDocuments)
	g.GET("/documents/:id", h.GetDocument)
	g.DELETE("/documents/:id", h.DeleteDocument)
	g.POST("/documents/:id/analyze", h.AnalyzeDocument)
	g.POST("/documents/:id/retry", h.RetryDocument)
	g.POST("/documents/:id/reparse", h.ReparseDocument)
	g.GET("/documents/:id/jobs", h.ListJobs)
	g.GET("/documents/:id/versions", h.ListVersions)
	g.GET("/documents/:id/chunks", h.GetChunks)
	g.GET("/jobs/:id", h.GetJob)
	g.GET("/versions/:vid", h.GetVersion)
	g.POST("/versions/:vid/current", h.SetCurrentVersion)
	g.PUT("/versions/:vid", h.SaveVersion)
	g.DELETE("/versions/:vid", h.DeleteVersion)
	g.PATCH("/versions/:vid/diagrams/:did", h.UpdateDiagram)
	g.GET("/versions/:vid/export", h.ExportVersion)

	r.NoRoute(spaHandler(webFS))
	return r
}

func requestLogger() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		if strings.HasPrefix(c.Request.URL.Path, "/api/") {
			log.Printf("%s %s %d %s", c.Request.Method, c.Request.URL.Path, c.Writer.Status(), time.Since(start).Round(time.Millisecond))
		}
	}
}

// spaHandler 优先返回静态文件，找不到则回退 index.html（前端路由）。
func spaHandler(webFS fs.FS) gin.HandlerFunc {
	return func(c *gin.Context) {
		if strings.HasPrefix(c.Request.URL.Path, "/api/") {
			fail(c, http.StatusNotFound, CodeNotFound, "接口不存在")
			return
		}
		rel := strings.TrimPrefix(path.Clean(c.Request.URL.Path), "/")
		if rel == "" || rel == "." {
			rel = "index.html"
		}
		if body, err := fs.ReadFile(webFS, rel); err == nil {
			ct := mime.TypeByExtension(filepath.Ext(rel))
			if ct == "" {
				ct = "application/octet-stream"
			}
			c.Header("Cache-Control", cacheControlFor(rel))
			c.Data(http.StatusOK, ct, body)
			return
		}
		index, err := fs.ReadFile(webFS, "index.html")
		if err != nil {
			c.String(http.StatusOK, "前端资源未构建：请先在 web 目录执行 npm run build")
			return
		}
		// index.html 每次校验，避免换版后浏览器仍用旧壳、加载旧 JS。
		c.Header("Cache-Control", "no-cache")
		c.Data(http.StatusOK, "text/html; charset=utf-8", index)
	}
}

// cacheControlFor 带内容哈希的构建产物可长缓存，其余资源每次校验。
func cacheControlFor(rel string) string {
	if strings.HasPrefix(rel, "assets/") {
		return "public, max-age=31536000, immutable"
	}
	return "no-cache"
}

func (h *Handler) Health(c *gin.Context) {
	ok(c, gin.H{"status": "ok", "version": h.Version, "pid": pidOf()})
}
