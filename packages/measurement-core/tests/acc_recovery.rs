use measurement_core::engine::{Core, CoreConfig, Emission, PushOutput, WallAnchor};
use measurement_core::parser::Sensor;

fn packet(
    core: &mut Core,
    sensor: Sensor,
    second: u32,
    sample: [u8; 6],
    count: usize,
) -> PushOutput {
    let mut bytes = (second * 32768).to_le_bytes().to_vec();
    bytes.extend(sample.repeat(count));
    core.push_packet(
        sensor,
        &bytes,
        u64::from(second) * 1_000_000,
        WallAnchor {
            wall_ms: 10_000,
            monotonic_us: 0,
        },
    )
}

#[test]
fn acc_expires_while_ppg_continues_and_survives_restore() {
    let cfg = CoreConfig::default();
    let mut core = Core::new(cfg.clone()).unwrap();
    packet(&mut core, Sensor::Acc, 1, [0; 6], 30);
    let mut core = Core::restore(cfg, &core.checkpoint()).unwrap();
    let frames: Vec<_> = (1..=42)
        .flat_map(|t| packet(&mut core, Sensor::Ppg, t, [0; 6], 50).frames)
        .collect();
    let motion = |ms| {
        &frames
            .iter()
            .find(|f| f.observed_at_ms == ms)
            .unwrap()
            .metrics
            .motion
    };
    assert_eq!(motion(14_000).value, Some(0.0));
    assert_eq!(motion(15_000).value, None);
    assert_eq!(motion(51_000).reason.as_deref(), Some("no_recent_acc"));
    assert_eq!(motion(51_000).last_valid_observed_at_ms, Some(14_000));
}

#[test]
fn resumed_acc_excludes_previous_motion() {
    let mut core = Core::new(CoreConfig::default()).unwrap();
    packet(&mut core, Sensor::Acc, 1, [0, 0, 0, 0, 0, 96], 30);
    let resumed = packet(&mut core, Sensor::Acc, 6, [0; 6], 30);
    assert!(resumed
        .emissions
        .iter()
        .any(|e| matches!(e, Emission::Acc(a) if a.result.motion == Some(0.0))));
}

#[test]
fn sub_gravity_comparison_only() {
    use measurement_core::dsp::acc::{analyze, AccPoint};
    // 비교 전용 후보: 기존 1g 초과분과 창 평균 크기 대비 절대편차 중 큰 값을 사용한다.
    for (levels, expected) in [([0.8, 0.8], 0.0), ([0.7, 0.9], 0.1)] {
        let points = levels.map(|g| AccPoint {
            ts: 0.0,
            x: 0.6 * g,
            y: 0.8 * g,
            z: 0.0,
        });
        let mags = points.map(|p| p.x.hypot(p.y).hypot(p.z));
        let center = mags.iter().sum::<f64>() / mags.len() as f64;
        let candidate = mags
            .map(|m| (m - 1.0).max((m - center).abs()))
            .iter()
            .sum::<f64>()
            / mags.len() as f64;
        assert!((candidate - expected).abs() < 1e-12);
        assert_eq!(analyze(&points).unwrap().motion, Some(0.0));
    }
}

#[test]
fn long_batch_after_gap_keeps_device_time() {
    let mut core = Core::new(CoreConfig::default()).unwrap();
    packet(&mut core, Sensor::Acc, 1, [0, 0, 0, 0, 0, 96], 30);
    let out = packet(&mut core, Sensor::Acc, 7, [0; 6], 60);
    assert_eq!(out.sample_times.last(), Some(&17_000.0));
    for emission in out.emissions {
        if let Emission::Acc(acc) = emission {
            assert_eq!(acc.result.motion, Some(0.0));
        }
    }
}

#[test]
fn delayed_frame_uses_only_acc_available_at_frame_time() {
    let mut core = Core::new(CoreConfig::default()).unwrap();
    packet(&mut core, Sensor::Acc, 1, [0; 6], 30);
    packet(&mut core, Sensor::Acc, 2, [0, 0, 0, 0, 0, 96], 30);
    let mut core = Core::restore(CoreConfig::default(), &core.checkpoint()).unwrap();
    let frames: Vec<_> = (1..=3)
        .flat_map(|t| packet(&mut core, Sensor::Ppg, t, [0; 6], 50).frames)
        .collect();
    assert_eq!(frames[0].observed_at_ms, 11_000);
    assert_eq!(frames[0].metrics.motion.value, Some(0.0));
    assert!(frames[1].metrics.motion.value.unwrap() > 0.0);
}
