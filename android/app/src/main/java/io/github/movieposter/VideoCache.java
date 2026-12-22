package io.github.movieposter;

import android.os.Process;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/**
 * Keeps the slideshow's videos on the stick, so they start at once instead of loading each time.
 * Until a video is here it is simply streamed. A link is assumed to always be the same video.
 */
class VideoCache {
    private static final long KEEP_FREE = 1024L * 1024 * 1024; // well above where Fire OS starts to complain

    private final File folder;
    private volatile Set<String> wanted = Collections.emptySet();
    private boolean running;
    private volatile boolean streaming;

    VideoCache(File cacheDir) {
        folder = new File(cacheDir, "videos");
    }

    /** The saved copy, or null when there is none yet. */
    File find(String url) {
        File file = file(url);
        return file.exists() ? file : null;
    }

    /** While a video is playing straight from the internet, downloads leave it most of the Wi-Fi. */
    void setStreaming(boolean now) {
        streaming = now;
    }

    void forget(String url) {
        file(url).delete();
    }

    /** Downloads what is missing, one at a time, and deletes everything else. Cheap to repeat. */
    synchronized void keep(Set<String> urls) {
        wanted = urls;
        if (running) return;
        running = true;
        new Thread(this::run, "video-cache").start();
    }

    private void run() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        try {
            folder.mkdirs();
            Set<String> urls = wanted;
            Set<String> names = new HashSet<>();
            for (String url : urls) names.add(file(url).getName());
            File[] files = folder.listFiles();
            if (files != null) for (File file : files) if (!names.contains(file.getName())) file.delete();
            for (String url : urls) {
                if (!url.startsWith("https://") || find(url) != null) continue;
                try {
                    download(url);
                } catch (IOException error) {
                    // Tried again the next time the page asks, within a minute.
                }
            }
        } finally {
            synchronized (this) {
                running = false;
            }
        }
    }

    private void download(String url) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(30000);
        File part = new File(folder, "part");
        try (InputStream in = connection.getInputStream()) {
            long size = Long.parseLong(String.valueOf(connection.getHeaderField("Content-Length")));
            if (connection.getResponseCode() != 200 || folder.getUsableSpace() < size + KEEP_FREE) return;
            try (FileOutputStream out = new FileOutputStream(part)) {
                byte[] buffer = new byte[64 * 1024];
                for (int n; (n = in.read(buffer)) > 0; ) {
                    if (!wanted.contains(url)) return;
                    out.write(buffer, 0, n);
                    if (streaming) Thread.sleep(n / 300); // about 300 KB a second
                }
                out.getFD().sync(); // the power is cut without warning
            }
            if (part.length() == size) part.renameTo(file(url));
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
        } catch (NumberFormatException error) {
            // No size given, so a cut-off download could not be told from a whole one: stream it.
        } finally {
            part.delete();
            connection.disconnect();
        }
    }

    private File file(String url) {
        return new File(folder, UUID.nameUUIDFromBytes(url.getBytes()).toString());
    }
}
