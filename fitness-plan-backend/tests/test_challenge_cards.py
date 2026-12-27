from unittest import TestCase

from app.api.challenges import challenge_page
from app.services.insights import movement_part


class ChallengeCards(TestCase):
    def test_pagination_never_uses_more_than_three_rows_or_loses_cards(self):
        self.assertEqual(challenge_page(0, 4, 20), (1, 1, 0, 12))
        self.assertEqual(challenge_page(18, 4, 20), (2, 2, 12, 12))
        for columns in range(1, 6):
            for total in range(60):
                visited = []
                _, pages, _, _ = challenge_page(total, columns, 1)
                for page in range(1, pages + 1):
                    _, _, offset, limit = challenge_page(total, columns, page)
                    self.assertEqual(limit, columns * 3)
                    visited.extend(range(offset, min(offset + limit, total)))
                self.assertEqual(visited, list(range(total)))

    def test_classify_current_unknowns_and_distinguish_similar_movements(self):
        expected = {"髋部拉伸":"热身与拉伸", "上斜推胸":"胸", "垂直推胸":"胸",
                    "直杆下压":"手臂", "直臂下压":"背", "器械推肩":"肩", "坐姿推肩":"肩",
                    "坐姿髋内收":"腿", "腿弯举":"腿", "反向飞鸟":"肩",
                    "Close-grip bench press":"手臂", "Jump rope":"有氧", "动作甲":"其他动作"}
        self.assertEqual({name:movement_part(name) for name in expected}, expected)
