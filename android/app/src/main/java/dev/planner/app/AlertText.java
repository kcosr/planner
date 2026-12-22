package dev.planner.app;

import android.content.Context;

import java.text.DateFormat;
import java.text.SimpleDateFormat;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Local dates and times from the engine in this phone's format. The engine has
 * already applied the calendar zone, which can differ from the phone's.
 */
record AlertText(DateFormat clock, DateFormat date, String tomorrow) {
    AlertText {
        clock.setTimeZone(TimeZone.getTimeZone("UTC"));
        date.setTimeZone(TimeZone.getTimeZone("UTC"));
    }

    static AlertText of(Context context) {
        var locale = Locale.getDefault(Locale.Category.FORMAT);
        String day = android.text.format.DateFormat.getBestDateTimePattern(locale, "EEEMMMd");
        return new AlertText(android.text.format.DateFormat.getTimeFormat(context),
                new SimpleDateFormat(day, locale), context.getString(R.string.alert_tomorrow));
    }

    private static Date utc(LocalDateTime at) {
        return Date.from(at.toInstant(ZoneOffset.UTC));
    }

    String when(String local, String today) {
        var at = LocalDateTime.parse(local);
        var from = LocalDate.parse(today);
        String time = clock.format(utc(at));
        if (at.toLocalDate().equals(from)) return time;
        return (at.toLocalDate().equals(from.plusDays(1)) ? tomorrow : date.format(utc(at))) + ", " + time;
    }

    String day(String day) {
        return date.format(utc(LocalDate.parse(day).atStartOfDay()));
    }
}
