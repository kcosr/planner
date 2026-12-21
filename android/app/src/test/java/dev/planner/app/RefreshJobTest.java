package dev.planner.app;

import org.junit.Test;

import java.util.List;

import static dev.planner.app.RefreshJob.*;
import static org.junit.Assert.*;

public final class RefreshJobTest {
    @Test public void syncAndReminderSwitchesAreIndependentForExistingRegistrations() {
        for (String mode : List.of("paired", "setup")) {
            for (boolean reminders : List.of(true, false)) {
                for (boolean sync : List.of(true, false)) {
                    assertEquals(reminders, permitted(MAINTENANCE, mode, reminders, sync));
                    assertEquals(sync, permitted(PERIODIC, mode, reminders, sync));
                    assertEquals(sync, permitted(SOON, mode, reminders, sync));
                }
            }
        }
    }

    @Test public void onlyLocalMaintenanceRunsBeforeAnImportIsConfirmed() {
        for (String mode : List.of("local", "join")) {
            assertTrue(permitted(MAINTENANCE, mode, true, false));
            assertFalse(permitted(MAINTENANCE, mode, false, true));
            assertFalse(permitted(PERIODIC, mode, true, true));
            assertFalse(permitted(SOON, mode, true, true));
        }
    }

    @Test public void jobsLeftOverAfterLockOrUnpairCannotStart() {
        for (int job : List.of(SOON, PERIODIC, MAINTENANCE)) {
            assertFalse(permitted(job, "locked", true, true));
            assertFalse(permitted(job, "empty", true, true));
        }
    }
}
