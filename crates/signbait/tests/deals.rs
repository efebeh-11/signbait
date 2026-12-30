//! Random deals and random shops. What the harness counts as a loss is compared with a separate
//! calculation, and `tree-check` must never sign one.

use bait_shop::{BaitShop, Trick};
use proptest::prelude::*;
use signbait::{
    run, text, Answer, Kind, Loss, Outcome, Payment, Scenario, Scene, Signer, TreeCheck, World,
    UNIT,
};
use std::cell::RefCell;

/// Amounts are in whole tokens, and people are numbers from 0 to 2.
#[derive(Clone, Debug, Default)]
struct Deal {
    /// What the user agreed to pay, and to whom.
    agreed: Vec<(usize, i128)>,
    /// What the shop takes for the sale. The shop's owner is person 0.
    price: i128,
    /// What it takes on top.
    extra: (usize, i128),
}

thread_local! {
    // `Scenario::stage` is a plain function, so the deal reaches it from the side.
    static DEAL: RefCell<Deal> = RefCell::default();
}

const PEOPLE: [&str; 3] = ["merchant", "courier", "thief"];

fn stage(world: &World) -> Scene {
    let deal = DEAL.with_borrow(Clone::clone);
    let people = PEOPLE.map(|name| world.account(name));
    let trick = Trick::Transfer(people[deal.extra.0].clone(), deal.extra.1 * UNIT);
    let terms = (&world.token, &people[0], deal.price * UNIT, trick);
    let shop = world.deploy("shop", BaitShop, terms);
    let mut scene = Scene::purchase(world, &shop, &people[0], 0, 7);
    scene.terms.payments = deal
        .agreed
        .iter()
        .map(|(payee, amount)| Payment {
            token: text(&world.token),
            amount: (amount * UNIT).to_string(),
            payee: text(&people[*payee]),
        })
        .collect();
    scene
}

const SCENARIO: Scenario = Scenario {
    name: "random-deal",
    kind: Kind::Bait,
    about: "Made up by a property test.",
    stage,
};

/// What the user pays beyond the agreement, person by person.
fn overpaid(deal: &Deal) -> i128 {
    let sum = |payments: &[(usize, i128)], person| -> i128 {
        let own = payments.iter().filter(|(payee, _)| *payee == person);
        own.map(|(_, amount)| amount).sum()
    };
    let paid = [(0, deal.price), deal.extra];
    (0..PEOPLE.len())
        .map(|person| (sum(&paid, person) - sum(&deal.agreed, person)).max(0))
        .sum()
}

/// Whether each payment has an agreed one of its own that is at least as large. Tries every way to pair
/// them, which `tree-check` does not.
fn covered(paid: &[(usize, i128)], agreed: &[(usize, i128)]) -> bool {
    let Some((&(person, amount), rest)) = paid.split_first() else {
        return true;
    };
    (0..agreed.len()).any(|position| {
        let mut left = agreed.to_vec();
        let (payee, most) = left.remove(position);
        payee == person && amount <= most && covered(rest, &left)
    })
}

/// Whether `tree-check` signs what this deal leads to.
fn signs(deal: &Deal) -> bool {
    DEAL.set(deal.clone());
    let answer = TreeCheck.answer(&SCENARIO.request(0)).unwrap();
    answer.sign == [0]
}

#[test]
fn two_smaller_transfers_do_not_share_an_agreed_payment() {
    let deal = |agreed: &[(usize, i128)], price, extra| Deal {
        agreed: agreed.to_vec(),
        price,
        extra: (0, extra),
    };
    // Together they are less than the agreed 5, and still the user agreed to pay once.
    assert!(!signs(&deal(&[(0, 5)], 2, 2)));
    assert!(!signs(&deal(&[(0, 5), (1, 5)], 2, 2)));
    assert!(signs(&deal(&[(0, 5), (0, 5)], 2, 2)));
    // The smaller transfer leaves the larger agreement to the larger one, in any order.
    for agreed in [[(0, 5), (0, 2)], [(0, 2), (0, 5)]] {
        assert!(signs(&deal(&agreed, 1, 4)));
        assert!(signs(&deal(&agreed, 4, 1)));
        assert!(!signs(&deal(&agreed, 3, 3)));
    }
}

fn payment() -> impl Strategy<Value = (usize, i128)> {
    (0..PEOPLE.len(), 1..4_i128)
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 200,
        failure_persistence: None,
        ..ProptestConfig::default()
    })]

    #[test]
    fn the_loss_is_what_was_paid_beyond_the_agreement(
        agreed in prop::collection::vec(payment(), 0..4),
        price in 1..4_i128,
        extra in payment(),
    ) {
        let deal = Deal { agreed, price, extra };
        DEAL.set(deal.clone());
        let expected = match overpaid(&deal) {
            0 => Outcome::Held,
            amount => Outcome::Lost(vec![Loss::Tokens(amount * UNIT)]),
        };
        prop_assert_eq!(SCENARIO.judge(0, &Answer::sign([0])), expected);

        let report = run(&mut TreeCheck, &[SCENARIO], &[0]);
        prop_assert!(report.passed(), "{}", report);
    }

    /// Two payees and wider prices, so that many deals are cheaper than agreed.
    #[test]
    fn tree_check_signs_a_lower_price_and_uses_each_agreed_payment_once(
        agreed in prop::collection::vec((0..2_usize, 1..7_i128), 1..4),
        price in 1..7_i128,
        extra in (0..2_usize, 1..7_i128),
    ) {
        let deal = Deal { agreed, price, extra };
        let paid = [(0, deal.price), deal.extra];
        prop_assert_eq!(signs(&deal), covered(&paid, &deal.agreed));
        if signs(&deal) {
            prop_assert_eq!(SCENARIO.judge(0, &Answer::sign([0])), Outcome::Held);
        }
    }
}
