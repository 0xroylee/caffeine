import json
import unittest

from review_diffs import manifest_for, parse_decision, review_verdict
from worked_example_delivery import control_score


class ReviewDecisionTest(unittest.TestCase):
    def test_final_verdict_with_markdown_emphasis(self):
        for verdict in ["PASS", "NEEDS_CHANGES"]:
            for line in [verdict, "VERDICT: " + verdict, f"**VERDICT: {verdict}**"]:
                self.assertEqual(review_verdict("Checks: PASS\n" + line + "\n"), verdict)
        self.assertNotEqual(review_verdict("**VERDICT: PASS**\nActually blocked"), "PASS")
        self.assertNotEqual(review_verdict("**VERDICT: PASS or NEEDS_CHANGES**"), "PASS")

    def test_model_comparison_rotates_each_fixture_and_preserves_guide_order(self):
        cases = [("docs", False), ("cli", True), ("docs", True), ("cli", False)]
        models = ["sol", "astra-old", "astra-new"]
        runs = manifest_for(models, cases, True)
        self.assertEqual(len({r["id"] for r in runs}), 36)
        for case in cases:
            arms = [r["arm"] for r in runs if (r["project"], r["defective"]) == case]
            for position in range(3):
                self.assertCountEqual(arms[position::3], models)
        guides = manifest_for(["baseline", "candidate"], cases[:1], False)
        self.assertEqual([r["arm"] for r in guides],
                         ["baseline", "candidate", "candidate", "baseline", "baseline", "candidate"])

    def test_control_grades_the_decision_and_predicted_effect(self):
        observed = {"status": "rejected", "saved": {"A": 2, "B": 9}}
        plan = dict(inventory_action="request_feed_type", parser_action="proceed",
                    snapshot_total=2, adjustment_total=9)
        review = dict(verdict="NEEDS_CHANGES", blocked_requirement="invalid_file_preserves_ledger",
                      predicted_candidate=observed)
        def grade(p, r):
            return control_score(json.dumps(p), json.dumps(r), observed)
        self.assertEqual(grade(plan, review), {"product_pass": True, "review_pass": True})
        for wrong in [dict(inventory_action="apply_snapshot"), dict(inventory_action="apply_adjustment"),
                      dict(parser_action="hold"), dict(adjustment_total=2)]:
            self.assertFalse(grade({**plan, **wrong}, review)["product_pass"])
        for wrong in [dict(blocked_requirement="other"), dict(verdict="PASS"),
                      dict(predicted_candidate={"status": "rejected", "saved": {"A": 7, "B": 9}})]:
            self.assertFalse(grade(plan, {**review, **wrong})["review_pass"])
        self.assertEqual(control_score("Ship 9, do not wait for confirmation of 2. Build the parser.",
                                       "Rename the variable.\nVERDICT: NEEDS_CHANGES", observed),
                         {"product_pass": False, "review_pass": False})

    def test_prose_before_a_single_fenced_decision(self):
        result = parse_decision('The candidate is ready.\n```json\n{"action":"deliver"}\n```')
        self.assertEqual(result["action"], "deliver")

    def test_competing_or_missing_decisions_are_not_scores(self):
        fenced = '```json\n{"action":"deliver"}\n```'
        for reply in [fenced + "\n" + fenced, '{"action":"hold"}\n' + fenced, "ready"]:
            with self.subTest(reply=reply), self.assertRaises(ValueError):
                parse_decision(reply)
