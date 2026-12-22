package io.github.movieposter;

import android.app.Activity;
import android.graphics.Bitmap;
import android.net.http.SslError;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

/** Shows the poster page full screen and keeps the TV awake. */
public class MainActivity extends Activity {
    private static final String URL = "https://tooning.co/tv/";
    private WebView web;
    private VideoLayer video;
    private View cover; // black until the page is there, instead of the WebView's error page
    private boolean failed;
    private final Runnable retry = () -> web.loadUrl(URL);

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // Trailers start by themselves, with sound: nobody is there to press play.
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.setBackgroundColor(0xff000000);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                failed = false;
                video.release(); // the page reloads itself after a deploy
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                // No network yet (common right after boot): try again shortly.
                if (request.isForMainFrame()) retrySoon();
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                // Without power the stick forgets the time, so certificates look invalid at first.
                handler.cancel();
                if (error.getUrl().startsWith(URL)) retrySoon();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!failed) cover.setVisibility(View.GONE);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                recreate();
                return true;
            }
        });
        FrameLayout root = new FrameLayout(this);
        root.addView(web);
        cover = new View(this);
        cover.setBackgroundColor(0xff000000);
        root.addView(cover);
        setContentView(root);
        video = new VideoLayer(root);
        web.addJavascriptInterface(video, "TvPlayer");
        web.loadUrl(URL);
    }

    private void retrySoon() {
        failed = true;
        cover.setVisibility(View.VISIBLE);
        web.removeCallbacks(retry);
        web.postDelayed(retry, 2000);
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    // Home button: tells the page it is hidden, so a trailer doesn't keep playing.
    @Override
    protected void onPause() {
        video.setPaused(true);
        web.onPause();
        super.onPause();
        if (!isFinishing()) web.post(() -> BootReceiver.returnDuringStartup(this));
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        video.setPaused(false);
    }

    @Override
    protected void onDestroy() {
        web.removeCallbacks(retry);
        video.release();
        web.destroy();
        super.onDestroy();
    }
}
