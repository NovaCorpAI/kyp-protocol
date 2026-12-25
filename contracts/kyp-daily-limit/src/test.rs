#![cfg(test)]
extern crate std;

use soroban_sdk::{
    auth::{Context, ContractContext},
    symbol_short,
    testutils::{Address as _, Events as _, Ledger as _},
    vec, Address, Bytes, Env, IntoVal, String, Symbol, Vec,
};
use stellar_accounts::{
    policies::spending_limit::{SpendingLimitAccountParams, SpendingLimitError},
    smart_account::{ContextRule, ContextRuleType, Signer},
};

use crate::{KypDailyLimit, KypDailyLimitClient};

const USDC: i128 = 10_000_000; // 1 USDC, 7 decimals
const DAY: u32 = 17_280; // ledgers
const START: u32 = 1_000_000;

struct Fixture {
    e: Env,
    policy: KypDailyLimitClient<'static>,
    account: Address,
    token: Address,
    payee: Address,
    agent: Signer,
    rule: ContextRule,
}

fn rule(e: &Env, id: u32, context_type: ContextRuleType, signers: Vec<Signer>) -> ContextRule {
    ContextRule {
        id,
        context_type,
        name: String::from_str(e, "agent-payments"),
        signer_ids: Vec::from_iter(e, 0..signers.len()),
        signers,
        policies: Vec::new(e),
        policy_ids: Vec::new(e),
        valid_until: None,
    }
}

fn setup() -> Fixture {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_sequence_number(START);

    let policy = KypDailyLimitClient::new(&e, &e.register(KypDailyLimit, ()));
    let account = Address::generate(&e);
    let token = Address::generate(&e);
    let payee = Address::generate(&e);
    let agent = Signer::External(Address::generate(&e), Bytes::from_array(&e, &[1u8; 32]));
    let rule = rule(&e, 1, ContextRuleType::CallContract(token.clone()), vec![&e, agent.clone()]);

    Fixture { e, policy, account, token, payee, agent, rule }
}

impl Fixture {
    /// 10 USDC in any rolling day.
    fn install(&self) {
        self.install_with(10 * USDC, DAY);
    }

    fn install_with(&self, spending_limit: i128, period_ledgers: u32) {
        let params = SpendingLimitAccountParams { spending_limit, period_ledgers };
        self.policy.install(&params, &self.rule, &self.account);
    }

    fn call(&self, fn_name: Symbol, amount: i128) -> Context {
        Context::Contract(ContractContext {
            contract: self.token.clone(),
            fn_name,
            args: vec![
                &self.e,
                self.account.clone().into_val(&self.e),
                self.payee.clone().into_val(&self.e),
                amount.into_val(&self.e),
            ],
        })
    }

    fn transfer(&self, amount: i128) -> Context {
        self.call(symbol_short!("transfer"), amount)
    }

    fn signers(&self) -> Vec<Signer> {
        vec![&self.e, self.agent.clone()]
    }

    fn pay(&self, amount: i128) {
        self.policy.enforce(&self.transfer(amount), &self.signers(), &self.rule, &self.account);
    }

    fn try_pay(&self, amount: i128) -> bool {
        self.policy
            .try_enforce(&self.transfer(amount), &self.signers(), &self.rule, &self.account)
            .is_ok()
    }

    fn at(&self, ledger: u32) {
        self.e.ledger().set_sequence_number(ledger);
    }

    fn spent(&self) -> i128 {
        self.policy.get_spending_limit_data(&self.rule.id, &self.account).cached_total_spent
    }
}

/// Asserts that a `try_` call failed with the given contract error.
macro_rules! assert_err {
    ($res:expr, $err:expr) => {
        assert_eq!(
            $res.err().expect("expected the call to fail"),
            Ok(soroban_sdk::Error::from_contract_error($err as u32))
        )
    };
}

// ---------- enforce ----------

#[test]
fn counts_each_transfer_against_the_window() {
    let f = setup();
    f.install();
    f.pay(3 * USDC);
    f.pay(4 * USDC);
    assert_eq!(f.spent(), 7 * USDC);
    let data = f.policy.get_spending_limit_data(&f.rule.id, &f.account);
    assert_eq!(data.spending_history.len(), 2);
    assert_eq!(data.spending_limit, 10 * USDC);
    assert_eq!(data.period_ledgers, DAY);
}

/// x402 facilitators reject a payment whose simulation shows any contract
/// event other than the token transfer. This is the one thing this contract
/// changes in OpenZeppelin's policy.
#[test]
fn enforce_emits_no_events() {
    let f = setup();
    f.install();
    // Reading the events of the last call: the install event is gone after it.
    f.pay(3 * USDC);
    assert!(f.e.events().all().events().is_empty());
}

#[test]
fn allows_a_transfer_that_reaches_the_limit_exactly() {
    let f = setup();
    f.install();
    f.pay(6 * USDC);
    f.pay(4 * USDC);
    assert_eq!(f.spent(), 10 * USDC);
}

#[test]
fn rejects_the_transfer_that_would_pass_the_limit() {
    let f = setup();
    f.install();
    f.pay(6 * USDC);
    assert_err!(
        f.policy.try_enforce(&f.transfer(4 * USDC + 1), &f.signers(), &f.rule, &f.account),
        SpendingLimitError::SpendingLimitExceeded
    );
}

#[test]
fn rejects_one_transfer_above_the_limit() {
    let f = setup();
    f.install();
    assert_err!(
        f.policy.try_enforce(&f.transfer(10 * USDC + 1), &f.signers(), &f.rule, &f.account),
        SpendingLimitError::SpendingLimitExceeded
    );
}

#[test]
fn a_rejected_transfer_uses_nothing_of_the_window() {
    let f = setup();
    f.install();
    f.pay(6 * USDC);
    assert!(!f.try_pay(5 * USDC));
    assert_eq!(f.spent(), 6 * USDC);
    f.pay(4 * USDC);
}

#[test]
fn many_small_transfers_add_up() {
    let f = setup();
    f.install();
    for _ in 0..10 {
        f.pay(USDC);
    }
    assert!(!f.try_pay(1));
}

#[test]
fn the_window_rolls_a_transfer_stops_counting_one_period_later() {
    let f = setup();
    f.install();
    f.pay(6 * USDC);
    f.at(START + DAY / 2);
    f.pay(4 * USDC);
    // One ledger before the first transfer leaves the window.
    f.at(START + DAY - 1);
    assert!(!f.try_pay(USDC));
    // The first transfer left: 4 are still inside.
    f.at(START + DAY);
    f.pay(6 * USDC);
    assert_eq!(f.spent(), 10 * USDC);
    assert!(!f.try_pay(1));
    // The second one leaves too.
    f.at(START + DAY / 2 + DAY);
    f.pay(4 * USDC);
    assert_eq!(f.spent(), 10 * USDC);
}

#[test]
fn a_long_silence_empties_the_window() {
    let f = setup();
    f.install();
    f.pay(10 * USDC);
    f.at(START + 10 * DAY);
    f.pay(10 * USDC);
    let data = f.policy.get_spending_limit_data(&f.rule.id, &f.account);
    assert_eq!(data.spending_history.len(), 1);
    assert_eq!(data.cached_total_spent, 10 * USDC);
}

#[test]
fn a_zero_transfer_is_allowed_and_counts_nothing() {
    let f = setup();
    f.install();
    f.pay(10 * USDC);
    f.pay(0);
    let data = f.policy.get_spending_limit_data(&f.rule.id, &f.account);
    assert_eq!(data.spending_history.len(), 1);
}

#[test]
fn rejects_a_negative_amount() {
    let f = setup();
    f.install();
    assert_err!(
        f.policy.try_enforce(&f.transfer(-1), &f.signers(), &f.rule, &f.account),
        SpendingLimitError::LessThanZero
    );
}

#[test]
fn rejects_anything_that_is_not_transfer() {
    let f = setup();
    f.install();
    for name in ["approve", "transfer_from", "burn", "set_admin"] {
        assert_err!(
            f.policy.try_enforce(
                &f.call(Symbol::new(&f.e, name), USDC),
                &f.signers(),
                &f.rule,
                &f.account
            ),
            SpendingLimitError::NotAllowed
        );
    }
    assert_eq!(f.spent(), 0);
}

#[test]
fn rejects_a_transfer_whose_amount_is_missing_or_not_a_number() {
    let f = setup();
    f.install();
    let short = Context::Contract(ContractContext {
        contract: f.token.clone(),
        fn_name: symbol_short!("transfer"),
        args: vec![&f.e, f.account.clone().into_val(&f.e), f.payee.clone().into_val(&f.e)],
    });
    assert_err!(
        f.policy.try_enforce(&short, &f.signers(), &f.rule, &f.account),
        SpendingLimitError::NotAllowed
    );
    let wrong = Context::Contract(ContractContext {
        contract: f.token.clone(),
        fn_name: symbol_short!("transfer"),
        args: vec![
            &f.e,
            f.account.clone().into_val(&f.e),
            f.payee.clone().into_val(&f.e),
            f.payee.clone().into_val(&f.e),
        ],
    });
    assert_err!(
        f.policy.try_enforce(&wrong, &f.signers(), &f.rule, &f.account),
        SpendingLimitError::NotAllowed
    );
}

#[test]
fn rejects_when_nobody_signed() {
    let f = setup();
    f.install();
    assert_err!(
        f.policy.try_enforce(&f.transfer(USDC), &Vec::new(&f.e), &f.rule, &f.account),
        SpendingLimitError::NotAllowed
    );
}

#[test]
fn rejects_an_account_that_never_installed_it() {
    let f = setup();
    assert_err!(
        f.policy.try_enforce(&f.transfer(USDC), &f.signers(), &f.rule, &f.account),
        SpendingLimitError::SmartAccountNotInstalled
    );
}

#[test]
fn requires_the_smart_account_to_authorize() {
    let f = setup();
    f.install();
    f.e.set_auths(&[]);
    assert!(!f.try_pay(USDC));
}

#[test]
fn each_account_and_each_rule_has_its_own_window() {
    let f = setup();
    f.install();
    f.pay(10 * USDC);

    // Another account under the same contract.
    let other = Address::generate(&f.e);
    let params = SpendingLimitAccountParams { spending_limit: 10 * USDC, period_ledgers: DAY };
    f.policy.install(&params, &f.rule, &other);
    f.policy.enforce(&f.transfer(10 * USDC), &f.signers(), &f.rule, &other);

    // Another rule of the same account.
    let second = rule(
        &f.e,
        2,
        ContextRuleType::CallContract(f.token.clone()),
        vec![&f.e, f.agent.clone()],
    );
    f.policy.install(&params, &second, &f.account);
    f.policy.enforce(&f.transfer(10 * USDC), &f.signers(), &second, &f.account);

    assert!(!f.try_pay(1));
}

// ---------- install, uninstall, set_spending_limit: the library's own ----------

#[test]
fn install_refuses_a_rule_that_is_not_a_contract_call() {
    let f = setup();
    let params = SpendingLimitAccountParams { spending_limit: USDC, period_ledgers: DAY };
    let default_rule = rule(&f.e, 3, ContextRuleType::Default, vec![&f.e, f.agent.clone()]);
    assert_err!(
        f.policy.try_install(&params, &default_rule, &f.account),
        SpendingLimitError::OnlyCallContractAllowed
    );
}

#[test]
fn install_refuses_a_limit_or_a_period_of_zero() {
    let f = setup();
    for (spending_limit, period_ledgers) in [(0, DAY), (-1, DAY), (USDC, 0)] {
        let params = SpendingLimitAccountParams { spending_limit, period_ledgers };
        assert_err!(
            f.policy.try_install(&params, &f.rule, &f.account),
            SpendingLimitError::InvalidLimitOrPeriod
        );
    }
}

#[test]
fn install_twice_is_refused() {
    let f = setup();
    f.install();
    let params = SpendingLimitAccountParams { spending_limit: 99 * USDC, period_ledgers: DAY };
    assert_err!(
        f.policy.try_install(&params, &f.rule, &f.account),
        SpendingLimitError::AlreadyInstalled
    );
}

#[test]
fn uninstall_forgets_the_window() {
    let f = setup();
    f.install();
    f.pay(3 * USDC);
    f.policy.uninstall(&f.rule, &f.account);
    assert_err!(
        f.policy.try_get_spending_limit_data(&f.rule.id, &f.account),
        SpendingLimitError::SmartAccountNotInstalled
    );
    assert_err!(
        f.policy.try_uninstall(&f.rule, &f.account),
        SpendingLimitError::SmartAccountNotInstalled
    );
}

#[test]
fn the_owner_can_raise_the_limit_and_the_window_keeps_what_it_held() {
    let f = setup();
    f.install();
    f.pay(10 * USDC);
    assert!(!f.try_pay(USDC));
    f.policy.set_spending_limit(&(12 * USDC), &f.rule, &f.account);
    f.pay(2 * USDC);
    assert!(!f.try_pay(1));
    assert_eq!(f.spent(), 12 * USDC);
}

#[test]
fn lowering_the_limit_below_what_was_spent_stops_every_transfer_but_zero() {
    let f = setup();
    f.install();
    f.pay(8 * USDC);
    f.policy.set_spending_limit(&(5 * USDC), &f.rule, &f.account);
    assert!(!f.try_pay(1));
    f.pay(0);
    f.at(START + DAY);
    f.pay(5 * USDC);
}

#[test]
fn set_spending_limit_refuses_zero_and_an_account_without_the_policy() {
    let f = setup();
    assert_err!(
        f.policy.try_set_spending_limit(&USDC, &f.rule, &f.account),
        SpendingLimitError::SmartAccountNotInstalled
    );
    f.install();
    assert_err!(
        f.policy.try_set_spending_limit(&0, &f.rule, &f.account),
        SpendingLimitError::InvalidLimitOrPeriod
    );
}

#[test]
fn only_the_smart_account_changes_its_limit() {
    let f = setup();
    f.install();
    f.e.set_auths(&[]);
    assert!(f.policy.try_set_spending_limit(&(99 * USDC), &f.rule, &f.account).is_err());
    assert!(f.policy.try_uninstall(&f.rule, &f.account).is_err());
}

#[test]
fn a_short_window_works_the_same() {
    let f = setup();
    f.install_with(2 * USDC, 10);
    f.pay(2 * USDC);
    f.at(START + 9);
    assert!(!f.try_pay(1));
    f.at(START + 10);
    f.pay(2 * USDC);
}
