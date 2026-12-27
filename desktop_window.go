package main

import (
	"context"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// DesktopWindow coordinates window closing with the frontend and the native tray.
type DesktopWindow struct {
	app      *application.App
	window   *application.WebviewWindow
	icon     []byte
	tray     *application.SystemTray
	openItem *application.MenuItem
	quitItem *application.MenuItem
	ready    atomic.Bool
	pending  atomic.Bool
}

func desktopWindowOptions(screen *application.Screen) application.WebviewWindowOptions {
	options := application.WebviewWindowOptions{
		Title: appName, Width: 1260, Height: 780,
		MinWidth: 860, MinHeight: 520, URL: "/",
	}
	if screen == nil || screen.WorkArea.Width <= 0 || screen.WorkArea.Height <= 0 {
		return options
	}

	// Wails reports the work area in logical pixels, excluding the taskbar.
	const margin = 16
	area := screen.WorkArea
	options.Screen = screen
	options.MinWidth = min(options.MinWidth, area.Width)
	options.MinHeight = min(options.MinHeight, area.Height)
	options.Width = max(options.MinWidth, min(options.Width, area.Width-2*margin))
	options.Height = max(options.MinHeight, min(options.Height, area.Height-2*margin))
	return options
}

// ServiceStartup runs after Wails has enumerated displays and before windows are shown.
func (d *DesktopWindow) ServiceStartup(context.Context, application.ServiceOptions) error {
	d.app = application.Get()
	d.window = d.app.Window.NewWithOptions(desktopWindowOptions(d.app.Screen.GetPrimary()))
	d.window.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) {
		event.Cancel()
		d.pending.Store(true)
		if d.ready.Load() && d.pending.Swap(false) {
			d.window.EmitEvent("redispal:close-requested")
		}
	})
	return nil
}

// ReadyForCloseRequests delivers any request made while the frontend was starting.
func (d *DesktopWindow) ReadyForCloseRequests() bool {
	d.ready.Store(true)
	return d.pending.Swap(false)
}

// MinimiseToTray exposes a native way back to the workspace before hiding it.
func (d *DesktopWindow) MinimiseToTray(openLabel, quitLabel string) {
	application.InvokeSync(func() {
		if d.tray == nil {
			d.tray = d.app.SystemTray.New()
			if len(d.icon) != 0 {
				d.tray.SetIcon(d.icon)
			}
			d.tray.SetTooltip(appName)
			d.tray.OnClick(d.restore).OnDoubleClick(d.restore).OnRightClick(d.tray.OpenMenu)
			menu := d.app.Menu.New()
			d.openItem = menu.Add(openLabel).OnClick(func(*application.Context) { d.restore() })
			d.quitItem = menu.Add(quitLabel).OnClick(func(*application.Context) {
				d.restore()
				d.window.EmitEvent("redispal:tray-quit-requested")
			})
			d.tray.SetMenu(menu)
		} else {
			d.openItem.SetLabel(openLabel)
			d.quitItem.SetLabel(quitLabel)
		}
		d.tray.Show()
		d.window.Hide()
	})
}

// restore shows and focuses the same live WebView window.
func (d *DesktopWindow) restore() {
	application.InvokeSync(func() {
		if d.window == nil {
			return
		}
		d.window.Show()
		d.window.UnMinimise()
		d.window.Focus()
		if d.tray != nil {
			d.tray.Hide()
		}
	})
}
