import unittest
from unittest.mock import patch

from gpu_policy import Monitor, Policy


def memory(free=18500, own=10000, util=20):
    return dict(total_mib=32607, free_mib=free, worker_mib=own, utilization=util)


class PolicyTests(unittest.TestCase):
    def setUp(self):
        self.policy = Policy()

    def decide(self, now, sample=None, **changes):
        settings = dict(workers=1, active=1, backlog=3, dual_verified=True, shared_verified=True)
        settings.update(changes)
        return self.policy.decide(sample or memory(), now=now, **settings)

    def test_cold_start_one_even_with_large_batch(self):
        self.assertEqual(self.decide(0, memory(16384, 0), workers=0, active=0, backlog=100).limit, 1)
        self.assertEqual(self.decide(1, memory(15871, 0), workers=0).limit, 0)
        self.assertEqual(self.decide(30, memory(16384, 0), workers=0).limit, 0)
        self.assertEqual(self.decide(31, memory(16384, 0), workers=0).limit, 1)

    def test_unverified_concurrency_disabled(self):
        for now in (0, 30):
            decision = self.policy.decide(memory(), now=now, workers=1, backlog=50)
            self.assertEqual(decision.limit, 1)
            self.assertFalse(decision.shared)

    def test_model_pressure_and_stable_recovery(self):
        def pressure(now, amount, **kwargs):
            return self.decide(now, dict(memory(), compute_mib=amount), simulation_link=True, **kwargs)
        self.assertEqual(pressure(0, 0).limit, 1)
        self.assertFalse(self.policy.simulation_active)
        self.assertFalse(pressure(1, 1300).emergency)
        self.assertTrue(self.policy.simulation_active)
        self.assertFalse(pressure(2, 0).emergency)
        self.assertTrue(self.policy.simulation_active)
        self.assertFalse(pressure(4, 2200).emergency)
        self.assertTrue(pressure(6, 2300).emergency)
        self.assertEqual(pressure(9, 2300, workers=0).limit, 0)
        self.assertEqual(pressure(38, 0, workers=0).limit, 0)
        self.assertEqual(pressure(40, 0, workers=0).limit, 1)
        self.assertFalse(self.policy.simulation_active)

    def test_faster_polling_does_not_duplicate_telemetry(self):
        for i in range(200):
            self.decide(i / 40)
        self.assertLessEqual(len(self.policy._samples), 4)
        self.assertFalse(self.decide(5, memory(17400)).shared)
        self.assertEqual(self.decide(5.1, memory(17400)).limit, 1)

    def test_excludes_own_workers_graphics_and_child_processes(self):
        monitor = Monitor.__new__(Monitor)
        monitor._nv = object()
        monitor._gpu = object()
        # WDDM reports graphics contexts in the compute list with missing memory.
        contexts = {1: None, 2: None, 3: None, 4: None}
        with patch.object(monitor, "_processes", side_effect=[contexts, {1: None}]), \
                patch.object(monitor, "_owned_pids", return_value={2}), \
                patch.object(monitor, "_adapter", return_value=(1, 1)), \
                patch.object(monitor, "_dedicated", return_value=1536) as measure:
            self.assertEqual(monitor.external_compute_mib([3]), 1536)
            measure.assert_called_once_with({4}, adapter=(1, 1))

    def test_compute_memory_skips_unrelated_processes_and_fails_closed(self):
        monitor = Monitor.__new__(Monitor)
        monitor._nv = object()
        monitor._gpu = object()
        with patch.object(monitor, "_owned_pids", return_value={2}), \
                patch.object(monitor, "_processes", side_effect=[
                    {2: 999, 3: 1024, 4: 512}, {4: None}, {4: None}, {4: None}, {4: None}, {},
                    OSError("unavailable")]), patch.object(monitor, "_adapter", return_value=None):
            self.assertEqual(monitor.external_compute_mib(), 1024)
            self.assertEqual(monitor.external_compute_mib(), 0)
            self.assertIsNone(monitor.external_compute_mib())
            self.assertIsNone(monitor.external_compute_mib())

    def test_unknown_compute_memory_does_not_hold_queue_forever(self):
        self.decide(0, dict(memory(), compute_mib=1200), simulation_link=True)
        self.assertTrue(self.decide(5, memory(), simulation_link=True).hold)
        self.assertFalse(self.decide(31, memory(), simulation_link=True).hold)

    def test_disable_link_preserves_emergency_limits(self):
        self.decide(0, dict(memory(), compute_mib=2048), simulation_link=True)
        self.assertTrue(self.policy.simulation_active)
        self.assertEqual(self.decide(1, memory(2048), simulation_link=False).limit, 0)
        self.assertFalse(self.policy.simulation_active)

    def test_fast_never_bypasses_warmup_calibration_or_memory_checks(self):
        self.assertEqual(self.decide(0, strategy="fast", backlog=1).limit, 1)
        self.assertEqual(self.decide(3, strategy="fast", backlog=1).limit, 2)
        self.assertEqual(self.decide(4, strategy="fast", backlog=1, dual_verified=False).limit, 1)
        self.assertEqual(self.decide(5, memory(16500), strategy="fast", backlog=1).limit, 1)

    def test_low_and_simulation_always_use_one_lane(self):
        self.decide(0)
        for strategy in ("low", "simulation"):
            decision = self.decide(3, strategy=strategy)
            self.assertEqual(decision.limit, 1)
            self.assertFalse(decision.shared)
        decision = self.decide(4, memory(17476), strategy="simulation")
        self.assertEqual(decision.limit, 0)
        self.assertTrue(decision.emergency)
        self.assertEqual(self.decide(36, memory(18000, 0), workers=0, strategy="simulation").limit, 0)

    def test_expand_only_after_stable_and_allow_four_active_plus_pending(self):
        self.assertEqual(self.decide(0).limit, 1)
        self.assertEqual(self.decide(2, backlog=2).limit, 1)
        decision = self.decide(3)
        self.assertEqual(decision.limit, 2)
        self.assertFalse(decision.shared)
        for now in (4, 5, 30):
            self.assertEqual(self.decide(now, memory(7100, 20900), workers=2, backlog=0).limit, 2)

    def test_load_and_budget_guards(self):
        self.decide(0)
        for options in (dict(heavy=True), dict(sample=memory(util=95)), dict(sample=memory(20000, None)),
                        dict(sample=memory(util=None)), dict(backlog=0)):
            with self.subTest(options):
                decision = self.decide(5, **options)
                self.assertEqual(decision.limit, 1)
                self.assertFalse(decision.shared)
        for options in (dict(max_workers=1), dict(secondary_peak_mib=14500), dict(reserve_mib=7000)):
            with self.subTest(options):
                self.assertEqual(self.decide(7, **options).limit, 1)

    def test_peak_growth_is_reserved(self):
        self.decide(0, memory(15000, 13000))
        self.assertEqual(self.decide(5).limit, 1)
        self.assertEqual(self.decide(9, memory(21000)).limit, 2)

    def test_retired_worker_peak_does_not_prevent_future_cold_starts(self):
        # A large scan filled VRAM. Its worker exited, leaving room for a normal paper.
        self.assertTrue(self.decide(0, memory(1800, 25000)).emergency)
        for second in range(1, 30):
            decision = self.decide(second, memory(26800, 0), workers=0, active=0)
            self.assertEqual(decision.limit, 0)
        decision = self.decide(30, memory(26800, 0), workers=0, active=0)
        self.assertEqual(decision.limit, 1)

    def test_exact_dual_budget_and_backlog(self):
        self.decide(0)
        minimum = 5120 + 12288 + (10752 - 10000)
        self.assertEqual(self.decide(3, memory(minimum - 1)).limit, 1)
        self.assertEqual(self.decide(4, memory(minimum), active=0).limit, 1)
        self.assertEqual(self.decide(5, memory(minimum)).limit, 2)

    def test_demote_secondary_and_do_not_oscillate(self):
        self.assertEqual(self.decide(0, memory(4800, 20000), workers=2).limit, 1)
        self.assertEqual(self.decide(3, memory(8000, 20000), workers=2).limit, 1)
        self.assertEqual(self.decide(5).limit, 1)
        self.assertEqual(self.decide(29).limit, 1)
        self.assertEqual(self.decide(30).limit, 2)

    def test_share_with_one_running_and_one_waiting(self):
        self.decide(0)
        self.assertTrue(self.decide(3, backlog=1).shared)
        self.assertFalse(self.decide(4, backlog=1, active=0).shared)
        self.assertFalse(self.decide(9, memory(7400), backlog=1).shared)

    def test_other_application_reclaims_one_then_drains_idle_primary(self):
        self.decide(0, memory(9500, 21000), workers=2)
        reduced = self.decide(1, memory(8400, 21000), workers=2)
        self.assertEqual(reduced.limit, 1)
        self.assertFalse(reduced.emergency)
        self.assertEqual(self.decide(2, memory(19200), active=0).limit, 1)
        self.assertEqual(self.decide(4, memory(18176), active=0).limit, 0)

    def test_stable_recovery_after_external_spike(self):
        self.decide(0, memory(20000))
        self.assertEqual(self.decide(1, memory(19300)).limit, 1)
        self.assertFalse(self.decide(2, memory(18800)).shared)
        self.assertEqual(self.decide(31).limit, 1)
        self.assertEqual(self.decide(32).limit, 2)

    def test_loading_own_model_does_not_trigger_release(self):
        for unknown in (False, True):
            self.policy = Policy()
            self.decide(0, memory(27000, None if unknown else 1000))
            self.assertEqual(self.decide(1, memory(18000, None if unknown else 10000), active=0).limit, 1)

    def test_pressure_and_emergency_boundaries(self):
        self.assertEqual(self.decide(0, memory(4095)).limit, 0)
        self.assertFalse(self.decide(1, memory(2049)).emergency)
        urgent = self.decide(2, memory(2048))
        self.assertTrue(urgent.emergency)
        self.assertEqual(urgent.limit, 0)
        self.assertEqual(self.decide(31).limit, 0)
        self.assertEqual(self.decide(32).limit, 1)

    def test_missing_monitor_does_not_grant_a_worker(self):
        with patch("gpu_policy.ct.WinDLL", side_effect=OSError, create=True):
            monitor = Monitor()
            self.assertEqual(self.decide(0, monitor.sample(), workers=0).limit, 0)
            monitor.close()

    def test_other_busy_gpu_prevents_start(self):
        self.assertEqual(self.decide(0, memory(20000, 0, 97), workers=0).limit, 0)
        self.assertEqual(self.decide(1, memory(20000, 0), workers=0).limit, 0)
        self.assertEqual(self.decide(30, memory(20000, 0), workers=0).limit, 1)
