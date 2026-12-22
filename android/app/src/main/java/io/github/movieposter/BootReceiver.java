package io.github.movieposter;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.SystemClock;
import android.os.UserManager;

/** Opens the posters as early as Android allows after power comes back. */
public class BootReceiver extends BroadcastReceiver {
    private static final long STARTUP_MS = 45_000;
    private static long openedAt = -STARTUP_MS;
    private static int returnsLeft;

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action) && !unlocked(context)) {
            // Too early for a WebView, whose storage is still locked: open right after.
            Context app = context.getApplicationContext();
            app.registerReceiver(new BroadcastReceiver() {
                @Override
                public void onReceive(Context c, Intent i) {
                    app.unregisterReceiver(this);
                    open(app);
                }
            }, new IntentFilter(Intent.ACTION_USER_UNLOCKED));
        } else if (Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            open(context);
        }
    }

    private static boolean unlocked(Context context) {
        return Build.VERSION.SDK_INT < 24
                || context.getSystemService(UserManager.class).isUserUnlocked();
    }

    private static void open(Context context) {
        openedAt = SystemClock.elapsedRealtime();
        returnsLeft = 3;
        start(context);
    }

    private static void start(Context context) {
        context.startActivity(new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    /** The Fire TV menu may still open over the posters during startup: come back, a few times. */
    static void returnDuringStartup(Context context) {
        if (SystemClock.elapsedRealtime() - openedAt > STARTUP_MS || returnsLeft == 0) return;
        returnsLeft -= 1;
        start(context.getApplicationContext());
    }
}
