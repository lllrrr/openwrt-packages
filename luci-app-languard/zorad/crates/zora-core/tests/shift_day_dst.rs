//! Separate test binary so changing TZ cannot race other unit tests in the lib test process.

extern "C" {
    fn tzset();
}

#[test]
fn shift_day_anchors_at_noon_across_dst_spring_forward() {
    std::env::set_var("TZ", "America/New_York");
    unsafe { tzset() };
    // 2026-03-08 is the US spring-forward day (23 local hours).
    assert_eq!(
        zora_core::app_ledger::shift_day("2026-03-09", 1).as_deref(),
        Some("2026-03-08")
    );
    assert_eq!(
        zora_core::app_ledger::shift_day("2026-03-09", 6).as_deref(),
        Some("2026-03-03")
    );
    assert_eq!(
        zora_core::app_ledger::shift_day("2026-03-08", 1).as_deref(),
        Some("2026-03-07")
    );
    // Fall-back day (25 local hours) also stays on calendar-day boundaries.
    assert_eq!(
        zora_core::app_ledger::shift_day("2026-11-02", 1).as_deref(),
        Some("2026-11-01")
    );
}
