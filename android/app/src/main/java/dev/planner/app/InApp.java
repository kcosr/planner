package dev.planner.app;

/** Ownership depends on when an alert was due. Android may deliver a wake-up much later. */
record InApp(long from, long until) {
    static final InApp HIDDEN = new InApp(0, 0);

    InApp show(boolean visible, long now) {
        if (visible == (until == Long.MAX_VALUE)) return this;
        return visible ? new InApp(now, Long.MAX_VALUE) : new InApp(from, now);
    }

    boolean covered(long at) {
        return from <= at && at < until;
    }
}
