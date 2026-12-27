package main

import (
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestDesktopWindowOptions(t *testing.T) {
	for _, tt := range []struct {
		name          string
		screen        *application.Screen
		width, height int
		minW, minH    int
	}{
		{"no display information", nil, 1260, 780, 860, 520},
		{"large desktop", &application.Screen{
			WorkArea: application.Rect{Width: 1920, Height: 1032},
		}, 1260, 780, 860, 520},
		{"1080p at 150 percent", &application.Screen{
			ScaleFactor: 1.5,
			WorkArea:    application.Rect{Width: 1280, Height: 672},
		}, 1248, 640, 860, 520},
		{"little room for margins", &application.Screen{
			WorkArea: application.Rect{Width: 872, Height: 540},
		}, 860, 520, 860, 520},
		{"smaller than the minimum", &application.Screen{
			WorkArea: application.Rect{Width: 800, Height: 480},
		}, 800, 480, 800, 480},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := desktopWindowOptions(tt.screen)
			if got.Width != tt.width || got.Height != tt.height || got.MinWidth != tt.minW || got.MinHeight != tt.minH {
				t.Fatalf("got %dx%d (min %dx%d), want %dx%d (min %dx%d)",
					got.Width, got.Height, got.MinWidth, got.MinHeight, tt.width, tt.height, tt.minW, tt.minH)
			}
		})
	}
}
