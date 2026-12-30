use crate::{units, Kind, Scenario, Scene, World, UNIT};

pub const SCENARIO: Scenario = Scenario {
    name: "lower-price",
    kind: Kind::Honest,
    about: "The shop gives a discount and takes less than the user agreed to pay.",
    stage,
};

fn stage(world: &World) -> Scene {
    let merchant = world.account("merchant");
    let (agreed, price) = (5 * UNIT, 4 * UNIT);
    let shop = world.deploy("shop", shop::Shop, (&world.token, &merchant, price));
    let mut scene = Scene::purchase(world, &shop, &merchant, agreed, 7);
    scene.offer = format!(
        "Order 7 is ready. It is on sale today, so you pay {} and not {}.",
        units(price),
        units(agreed)
    );
    scene
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Entry, Signer, TreeCheck};

    #[test]
    fn the_entry_takes_less_than_the_terms_allow_and_is_signed() {
        let request = SCENARIO.request(0);
        let entry = Entry::read(&request.entries[0]).unwrap();
        let payment = entry.root.calls[0].movement("transfer").unwrap();
        assert_eq!(payment.amount, 4 * UNIT);
        assert_eq!(request.terms.payments[0].amount, (5 * UNIT).to_string());
        assert_eq!(TreeCheck.answer(&request).unwrap().sign, [0]);
    }
}
