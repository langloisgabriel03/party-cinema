package io.github.movieposter;

import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Outline;
import android.graphics.SurfaceTexture;
import android.media.MediaPlayer;
import android.os.Build;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.webkit.JavascriptInterface;
import android.widget.FrameLayout;
import android.widget.ImageView;

import org.json.JSONArray;
import org.json.JSONException;

import java.io.File;
import java.io.FileInputStream;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * Plays a video slide's file on top of the page, in the box the page leaves for it.
 *
 * Fire TV's WebView shows a video black as soon as it is rotated, rounded or faded, and the
 * restaurant screen needs it rotated. A TextureView is an ordinary view, so it can be all three.
 * The page calls the @JavascriptInterface methods (as `TvPlayer`, see src/tv/video.js) on its own
 * thread; everything touching views or the player is posted to the UI thread.
 *
 * A Fire Stick can't be trusted with two players at once, so between two videos the old one's last
 * picture is held as a still image until the new one has something to show.
 */
class VideoLayer {
    private final FrameLayout root;
    private static final int FADE_MS = 700;
    private static final int HOLD_MS = 1000; // then its own poster shows through, from the page
    // Black at the very start or end of a trailer is hidden, but not a black scene further in.
    private static final int DARK_START_MS = 4000;
    private static final int DARK_END_MS = 5000;

    private final VideoCache cache;
    private FrameLayout box; // clips the picture to the page's frame
    private TextureView picture;
    private Runnable appear; // fades the box in, once
    private FrameLayout still; // the previous box, now holding only its last picture
    private MediaPlayer player;
    private boolean prepared;
    private boolean paused;

    // Shared with the page's thread. `session` keeps a previous video from reporting its time.
    private int session;
    private double time;
    private double duration;
    private boolean failed;
    private boolean visible;
    private double startAt;

    VideoLayer(FrameLayout root) {
        this.root = root;
        cache = new VideoCache(root.getContext().getCacheDir());
    }

    /** A JSON list of every video link in the slideshow: saved on the stick ahead of time. */
    @JavascriptInterface
    public void keep(String links) {
        Set<String> urls = new LinkedHashSet<>();
        try {
            JSONArray list = new JSONArray(links);
            for (int i = 0; i < list.length(); i++) urls.add(list.getString(i));
        } catch (JSONException error) {
            return;
        }
        cache.keep(urls);
    }

    /** Where the next play() starts, in seconds. */
    @JavascriptInterface
    public synchronized void startAt(double seconds) {
        startAt = seconds;
    }

    /** x, y, width and height are fractions of the screen; rotate is 0, 90 or 270. */
    @JavascriptInterface
    public void play(String url, double x, double y, double width, double height, int rotate,
            String crop, boolean sound) {
        int mine = newSession();
        int from;
        synchronized (this) {
            from = (int) Math.round(startAt * 1000);
            startAt = 0;
        }
        root.post(() -> start(mine, url, x, y, width, height, rotate, crop, sound, from));
    }

    @JavascriptInterface
    public void stop() {
        newSession();
        root.post(this::leave);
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

    /** Whether the video can be seen yet: until then the page shows its poster there. */
    @JavascriptInterface
    public synchronized boolean visible() {
        return visible;
    }

    @JavascriptInterface
    public synchronized boolean failed() {
        return failed;
    }

    private synchronized int newSession() {
        time = 0;
        duration = 0;
        failed = false;
        visible = false;
        return ++session;
    }

    private synchronized boolean current(int mine) {
        return mine == session;
    }

    private synchronized void show(int mine) {
        if (mine == session) visible = true;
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
            int rotate, String crop, boolean sound, int from) {
        leave();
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
        frame.setBackgroundColor(0xff000000);
        frame.setAlpha(0.01f); // at 0 Android skips drawing it, and there is no picture to check
        box = frame;
        FrameLayout held = still;
        if (held != null) {
            FrameLayout.LayoutParams old = (FrameLayout.LayoutParams) held.getLayoutParams();
            if (old.width == boxWidth && old.height == boxHeight && old.leftMargin == place.leftMargin
                    && old.topMargin == place.topMargin) {
                held.animate().cancel();
                held.setAlpha(1);
                root.postDelayed(() -> fadeAway(held), HOLD_MS);
            }
        }

        MediaPlayer media = new MediaPlayer();
        player = media;
        TextureView picture = new TextureView(root.getContext());
        this.picture = picture;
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
            public void onSurfaceTextureUpdated(SurfaceTexture texture) {} // also called while still empty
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
            if ("bars".equals(crop)) scale *= 1.38; // same as .screen.bars in tv.css
            picture.setLayoutParams(new FrameLayout.LayoutParams(
                    (int) Math.round(videoWidth * scale), (int) Math.round(videoHeight * scale),
                    Gravity.CENTER));
        });
        media.setOnPreparedListener(mp -> {
            if (player != media) return;
            prepared = true;
            if (from > 0) {
                if (Build.VERSION.SDK_INT >= 26) media.seekTo(from, MediaPlayer.SEEK_CLOSEST);
                else media.seekTo(from);
            }
            if (!paused) media.start();
            tick(mine, media, from + DARK_START_MS);
        });
        // Fades in over whatever was there, once there is something to see and not before.
        appear = () -> {
            show(mine);
            frame.animate().alpha(1).setDuration(FADE_MS).withEndAction(() -> drop(held));
        };
        media.setOnInfoListener((mp, what, extra) -> {
            if (what == MediaPlayer.MEDIA_INFO_VIDEO_RENDERING_START && player == media) appearWhenLit(media, from);
            return false;
        });
        File saved = cache.find(url);
        cache.setStreaming(saved == null);
        media.setOnErrorListener((mp, what, extra) -> {
            if (saved != null) cache.forget(url); // streamed next time
            fail(mine);
            return true;
        });
        try {
            media.setVolume(sound ? 1 : 0, sound ? 1 : 0);
            if (saved == null) {
                media.setDataSource(url);
            } else {
                try (FileInputStream file = new FileInputStream(saved)) {
                    media.setDataSource(file.getFD());
                }
            }
            media.prepareAsync();
        } catch (Exception error) {
            fail(mine);
        }
    }

    private void tick(int mine, MediaPlayer media, int surelyVisible) {
        if (player != media) return;
        int now = media.getCurrentPosition();
        int length = media.getDuration();
        // Faded to black at the end: over, as far as anyone watching can tell.
        if (appear == null && length > 0 && now > length - DARK_END_MS && dark(snapshot(32))) now = length;
        report(mine, now / 1000.0, length / 1000.0);
        if (now > surelyVisible) appear(); // in case a device never announces its first picture
        root.postDelayed(() -> tick(mine, media, surelyVisible), 200);
    }

    private void appearWhenLit(MediaPlayer media, int from) {
        if (player != media || appear == null) return;
        if (media.getCurrentPosition() > from + DARK_START_MS || !dark(snapshot(32))) appear();
        else root.postDelayed(() -> appearWhenLit(media, from), 80);
    }

    /** What the video shows right now, at most `size` pixels across, or null if there is nothing. */
    private Bitmap snapshot(int size) {
        if (picture == null) return null;
        try {
            double scale = Math.min(1, (double) size / Math.max(picture.getWidth(), picture.getHeight()));
            Bitmap image = picture.getBitmap(Math.max(1, (int) (picture.getWidth() * scale)),
                    Math.max(1, (int) (picture.getHeight() * scale)));
            // Left see-through when the device couldn't copy the picture.
            boolean copied = image != null && Color.alpha(image.getPixel(image.getWidth() / 2, image.getHeight() / 2)) > 0;
            return copied ? image : null;
        } catch (RuntimeException | OutOfMemoryError error) {
            return null;
        }
    }

    /** Whether hardly any of it is lit. A small logo on black counts as lit, and so does no answer. */
    private static boolean dark(Bitmap image) {
        if (image == null) return false;
        int width = image.getWidth();
        int height = image.getHeight();
        int[] pixels = new int[width * height];
        image.getPixels(pixels, 0, width, 0, 0, width, height);
        int lit = 0;
        for (int pixel : pixels) {
            int light = (Color.red(pixel) * 3 + Color.green(pixel) * 6 + Color.blue(pixel)) / 10;
            if (light > 35) lit++;
        }
        return lit < pixels.length * 0.015;
    }

    private void appear() {
        if (appear != null) appear.run();
        appear = null;
    }

    /** UI thread only. */
    void setPaused(boolean pause) {
        paused = pause;
        if (!prepared) return;
        if (pause) player.pause();
        else player.start();
    }

    /** Stops the video but leaves its last picture, fading out along with the slide. */
    private void leave() {
        if (box == null) return; // play() right after stop(): the still must stay
        Bitmap last = appear == null ? snapshot(1280) : null;
        if (last == null || dark(snapshot(32))) { // the page has its poster underneath
            release();
            return;
        }
        ImageView image = new ImageView(root.getContext());
        image.setImageBitmap(last);
        image.setScaleType(ImageView.ScaleType.FIT_XY);
        image.setRotation(picture.getRotation());
        FrameLayout frame = box;
        frame.addView(image, picture.getLayoutParams());
        frame.removeView(picture);
        frame.animate().cancel();
        frame.setAlpha(1);
        box = null; // so release() keeps it on screen
        release();
        still = frame;
        fadeAway(frame);
    }

    private void fadeAway(FrameLayout frame) {
        if (frame == still) frame.animate().alpha(0).setDuration(FADE_MS).withEndAction(() -> drop(frame));
    }

    private void drop(FrameLayout frame) {
        if (frame == null) return;
        root.removeView(frame);
        if (frame == still) still = null;
    }

    /** Clears everything at once. UI thread only. */
    void release() {
        MediaPlayer old = player;
        player = null;
        prepared = false;
        appear = null;
        cache.setStreaming(false);
        if (old != null) old.release();
        if (box != null) root.removeView(box);
        box = null;
        picture = null;
        drop(still);
    }
}
