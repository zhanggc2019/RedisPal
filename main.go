package main

import (
	"crypto/sha256"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"redismanager/internal/redisdesk"
	"runtime"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed all:frontend/dist
var assets embed.FS

const appName = "RedisPal"

// main embeds the Vue production build and starts the native Wails application.
func main() {
	frontend, err := fs.Sub(assets, "frontend/dist")
	if err != nil {
		log.Fatal(err)
	}
	icon, err := fs.ReadFile(frontend, "logo.png")
	if err != nil {
		log.Printf("load application icon: %v", err)
	}
	profile := os.Getenv("ARDM_WEBVIEW_PROFILE")
	if profile == "" {
		if config, err := os.UserConfigDir(); err == nil {
			// Reuse the existing WebView profile so a rename preserves saved settings and connections.
			profile = filepath.Join(config, "AnotherRedisDesktopManager-Wails", "WebView2")
		}
	}
	windows := application.WindowsOptions{WebviewUserDataPath: profile}
	desktopWindow := &DesktopWindow{icon: icon}
	releaseUpdates := newReleaseUpdates(buildVersion())
	configureDesktopTest(&windows, releaseUpdates)
	startup, err := redisdesk.ParseLaunchProfile(os.Args[1:])
	if err != nil {
		log.Print(err)
	}
	var credentialsDir string
	if profile != "" {
		profile = filepath.Clean(profile)
		if absolute, err := filepath.Abs(profile); err == nil {
			profile = absolute
		}
		credentialsDir = filepath.Join(profile, "RedisPalCredentials")
		windows.WebviewUserDataPath = profile
	}
	secrets := redisdesk.NewSecretStore(credentialsDir)
	singleInstance := &application.SingleInstanceOptions{UniqueID: profileInstanceID(profile)}
	singleInstance.OnSecondInstanceLaunch = func(application.SecondInstanceData) {
		desktopWindow.restore()
	}
	app := application.New(application.Options{
		Name:           appName,
		Icon:           icon,
		SingleInstance: singleInstance,
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(frontend),
		},
		Services: []application.Service{
			application.NewService(redisdesk.NewWorkspaceService(startup, secrets)),
			application.NewService(secrets),
			application.NewService(releaseUpdates),
			application.NewService(desktopWindow),
		},
		Windows: windows,
	})
	if configureUpdater(app) {
		releaseUpdates.native = app.Updater
	}
	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title: appName, Width: 1260, Height: 780,
		MinWidth: 860, MinHeight: 520, URL: "/",
	})
	desktopWindow.attach(app, window)
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// profileInstanceID prevents multiple processes from sharing one WebView profile.
func profileInstanceID(profile string) string {
	if runtime.GOOS == "windows" {
		profile = strings.ToLower(profile)
	}
	key := sha256.Sum256([]byte(profile))
	return fmt.Sprintf("com.redispal.%x", key[:12])
}
