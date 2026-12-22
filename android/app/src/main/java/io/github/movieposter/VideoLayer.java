package io.github.movieposter;

import android.graphics.Outline;
import android.graphics.SurfaceTexture;
import android.media.MediaPlayer;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.webkit.JavascriptInterface;
import android.widget.FrameLayout;

/**
 * Plays a video slide's file on top of the page, in the box the page leaves for it.
 *
 * Fire TV's WebView shows a video black as soon as it is rotated, rounded or faded, and the
 * restaurant screen needs it rotated. A TextureView is an ordinary view, so it can be all three.
 * The page calls the @JavascriptInterface methods (as `TvPlayer`, see src/tv/video.js) on its own
 * thread; everything touching views or the player is posted to the UI thread.
 */
class VideoLayer {
    private final FrameLayout root;
    private FrameLayout box; // clips the picture to the page's frame
    private MediaPlayer player;
    private boolean prepared;
    private boolean paused;

    // Shared with the page's thread. `session` keeps a previous video from reporting its time.
    private int session;
    private double time;
    private double duration;
    private boolean failed;

    VideoLayer(FrameLayout root) {
        this.root = root;
    }

    /** x, y, width and height are fractions of the screen; rotate is 0, 90 or 270. */
    @JavascriptInterface
    public void play(String url, double x, double y, double width, double height, int rotate,
            String crop, boolean sound) {
        int mine = newSession();
        root.post(() -> start(mine, url, x, y, width, height, rotate, crop, sound));
    }

    @JavascriptInterface
    public void stop() {
        newSession();
        root.post(this::release);
    }

    @JavascriptInterface
    public void pause() {
        root.post(() -> setPaused(true));
    }

    @JavascriptInterface
    public void resume() {
        root.post(() -> setPaused(false));
    }

    @JavascriptInterface
    public synchronized double time() {
        return time;
    }

    @JavascriptInterface
    public synchronized double duration() {
        return duration;
    }

    @JavascriptInterface
    public synchronized boolean failed() {
        return failed;
    }

    private synchronized int newSession() {
        time = 0;
        duration = 0;
        failed = false;
        return ++session;
    }

    private synchronized boolean current(int mine) {
        return mine == session;
    }

    private synchronized void fail(int mine) {
        if (mine == session) failed = true;
    }

    private synchronized void report(int mine, double now, double total) {
        if (mine != session) return;
        time = now;
        duration = total;
    }

    private void start(int mine, String url, double x, double y, double width, double height,
            int rotate, String crop, boolean sound) {
        release();
        if (!current(mine)) return;
        if (!url.startsWith("https://")) {
            fail(mine);
            return;
        }

        int boxWidth = (int) Math.round(width * root.getWidth());
        int boxHeight = (int) Math.round(height * root.getHeight());
        FrameLayout frame = new FrameLayout(root.getContext());
        FrameLayout.LayoutParams place = new FrameLayout.LayoutParams(boxWidth, boxHeight);
        place.leftMargin = (int) Math.round(x * root.getWidth());
        place.topMargin = (int) Math.round(y * root.getHeight());
        frame.setOutlineProvider(new ViewOutlineProvider() {
            @Override
            public void getOutline(View view, Outline outline) {
                // The page's corner radius: .8em, where the frame is about 50em across.
                float radius = Math.max(view.getWidth(), view.getHeight()) * 0.016f;
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), radius);
            }
        });
        frame.setClipToOutline(true);
        frame.setAlpha(0);
        box = frame;

        MediaPlayer media = new MediaPlayer();
        player = media;
        TextureView picture = new TextureView(root.getContext());
        picture.setRotation(rotate);
        picture.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override
            public void onSurfaceTextureAvailable(SurfaceTexture texture, int w, int h) {
                if (player != media) return;
                Surface surface = new Surface(texture);
                media.setSurface(surface);
                surface.release(); // the player keeps its own reference
            }

            @Override
            public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int w, int h) {}

            @Override
            public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) {
                if (player == media) media.setSurface(null);
                return true;
            }

            @Override
            public void onSurfaceTextureUpdated(SurfaceTexture texture) {
                // First real frame: fade in together with the slide.
                if (frame.getAlpha() == 0) frame.animate().alpha(1).setDuration(400);
            }
        });
        frame.addView(picture, new FrameLayout.LayoutParams(boxWidth, boxHeight, Gravity.CENTER));
        root.addView(frame, place);

        media.setOnVideoSizeChangedListener((mp, videoWidth, videoHeight) -> {
            if (videoWidth == 0 || videoHeight == 0) return;
            // The frame as the video sees it, before it is turned.
            boolean turned = rotate % 180 != 0;
            double across = (double) (turned ? boxHeight : boxWidth) / videoWidth;
            double down = (double) (turned ? boxWidth : boxHeight) / videoHeight;
            double scale = "whole".equals(crop) ? Math.min(across, down) : Math.max(across, down);
            if ("bars".equals(crop)) scale *= 1.35; // same as .screen.bars in tv.css
            picture.setLayoutParams(new FrameLayout.LayoutParams(
                    (int) Math.round(videoWidth * scale), (int) Math.round(videoHeight * scale),
                    Gravity.CENTER));
        });
        media.setOnPreparedListener(mp -> {
            if (player != media) return;
            prepared = true;
            if (!paused) media.start();
            tick(mine, media);
        });
        media.setOnErrorListener((mp, what, extra) -> {
            fail(mine);
            return true;
        });
        try {
            media.setVolume(sound ? 1 : 0, sound ? 1 : 0);
            media.setDataSource(url);
            media.prepareAsync();
        } catch (Exception error) {
            fail(mine);
        }
    }

    private void tick(int mine, MediaPlayer media) {
        if (player != media) return;
        report(mine, media.getCurrentPosition() / 1000.0, media.getDuration() / 1000.0);
        root.postDelayed(() -> tick(mine, media), 200);
    }

    /** UI thread only. */
    void setPaused(boolean pause) {
        paused = pause;
        if (!prepared) return;
        if (pause) player.pause();
        else player.start();
    }

    /** UI thread only. */
    void release() {
        MediaPlayer old = player;
        player = null;
        prepared = false;
        if (old != null) old.release();
        if (box != null) root.removeView(box);
        box = null;
    }
}
