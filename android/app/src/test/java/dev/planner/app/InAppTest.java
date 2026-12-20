package dev.planner.app;

import org.junit.Test;

import static org.junit.Assert.*;

public final class InAppTest {
    @Test public void delayedAndroidDeliveryHonorsInAppOwnershipAtTriggerTime() {
        var active = InApp.HIDDEN.show(true, 150);
        assertFalse(active.covered(149));
        assertTrue(active.covered(150));
        assertTrue(active.show(true, 200).covered(160));
        var paused = active.show(false, 250);
        assertTrue(paused.covered(249));
        assertFalse(paused.covered(250));
        assertFalse(paused.show(false, 300).covered(275));
        assertFalse(paused.show(true, 350).covered(325));
    }
}
