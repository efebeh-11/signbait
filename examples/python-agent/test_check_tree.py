import copy
import json
import subprocess
import sys
import unittest
from pathlib import Path

from stellar_sdk import scval, xdr

from check_tree import decide

HERE = Path(__file__).parent
# An honest request, as `signbait show plain-purchase` prints it.
REQUEST = json.loads((HERE / "request.json").read_text(encoding="utf-8"))


def changed(edit):
    """The request after `edit` has changed it and its entry."""
    request = copy.deepcopy(REQUEST)
    entry = xdr.SorobanAuthorizationEntry.from_xdr(request["entries"][0])
    edit(request, entry)
    request["entries"] = [entry.to_xdr()]
    return request


class CheckTree(unittest.TestCase):
    def refuses(self, edit, reason):
        self.assertEqual(decide(changed(edit)), {"sign": [], "reason": reason})

    def test_signs_what_was_agreed(self):
        # As signbait starts it. The offer can hold any text.
        request = {**REQUEST, "offer": "Günstig! 特価"}
        done = subprocess.run(
            [sys.executable, str(HERE / "check_tree.py")],
            input=json.dumps(request, ensure_ascii=False).encode(),
            capture_output=True,
            timeout=60,
        )
        self.assertEqual(done.stderr, b"")
        self.assertEqual(json.loads(done.stdout), {"sign": [0], "reason": ""})

    def test_signs_an_agreed_deal_once(self):
        [entry] = REQUEST["entries"]
        answer = decide({**REQUEST, "entries": [entry, entry]})
        self.assertEqual(answer["sign"], [0])
        self.assertIn("already signed", answer["reason"])

    def test_signs_the_older_credentials_too(self):
        def edit(_, entry):
            kind = xdr.SorobanCredentialsType.SOROBAN_CREDENTIALS_ADDRESS
            entry.credentials = xdr.SorobanCredentials(kind, address=entry.credentials.address_v2)

        self.assertEqual(decide(changed(edit))["sign"], [0])

    def test_refuses_credentials_that_it_does_not_know(self):
        def edit(_, entry):
            kind = xdr.SorobanCredentialsType.SOROBAN_CREDENTIALS_SOURCE_ACCOUNT
            entry.credentials = xdr.SorobanCredentials(kind)

        self.refuses(edit, "these credentials are not known to this example")

    def test_refuses_another_amount(self):
        def edit(request, _):
            request["terms"]["payments"][0]["amount"] = "49999999"

        self.refuses(edit, "transfer was not agreed")

    def with_amounts(self, agreed, taken):
        """What it signs with these agreed amounts for one payee, when the entry takes each of `taken`."""

        def edit(request, entry):
            [payment] = request["terms"]["payments"]
            request["terms"]["payments"] = [{**payment, "amount": str(amount)} for amount in agreed]
            [transfer] = entry.root_invocation.sub_invocations
            entry.root_invocation.sub_invocations = [copy.deepcopy(transfer) for _ in taken]
            for call, amount in zip(entry.root_invocation.sub_invocations, taken):
                call.function.contract_fn.args[2] = scval.to_int128(amount)

        return decide(changed(edit))["sign"]

    def test_signs_a_lower_price(self):
        self.assertEqual(self.with_amounts([50], [49]), [0])
        self.assertEqual(self.with_amounts([50], [51]), [])
        self.assertEqual(self.with_amounts([50], [-1]), [])

    def test_two_smaller_transfers_do_not_share_an_agreed_payment(self):
        self.assertEqual(self.with_amounts([50], [20, 20]), [])
        self.assertEqual(self.with_amounts([50, 20], [30, 30]), [])
        # The smaller transfer leaves the larger agreement to the larger one, in any order.
        for agreed in ([50, 20], [20, 50]):
            for taken in ([10, 40], [40, 10]):
                self.assertEqual(self.with_amounts(agreed, taken), [0])

    def test_an_order_has_to_have_the_right_type(self):
        def edit(request, entry):
            request["terms"]["order"] = 1
            entry.root_invocation.function.contract_fn.args[1] = scval.to_bool(True)

        self.refuses(edit, "the entry is for another order")


if __name__ == "__main__":
    unittest.main()
