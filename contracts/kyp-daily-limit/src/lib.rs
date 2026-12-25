//! # KYP daily limit
//!
//! A policy contract for OpenZeppelin `stellar-accounts` smart accounts: a
//! ceiling on what one rule may transfer in a rolling window of ledgers. A
//! rule that carries it next to `kyp-policy` gives an agent three limits the
//! network itself enforces: the evaluator's signature on every payment, a cap
//! per payment, and this ceiling per day.
//!
//! It is OpenZeppelin's spending limit policy
//! (`stellar_accounts::policies::spending_limit`): the same parameters, the
//! same stored data, the same error codes, and `install`, `uninstall`,
//! `set_spending_limit` and the read are that library's functions, called as
//! they are.
//!
//! Only `enforce` is written here, and it differs from the library's in one
//! thing: **it publishes no event**. x402 facilitators simulate a payment and
//! refuse it when the simulation shows any contract event other than the one
//! token transfer, so the library's `spending_limit_enforced` event would make
//! every payment under this policy unsettleable through them. The evidence of
//! a payment is its transaction; what the window holds can be read with
//! `get_spending_limit_data`.
//!
//! The window counts transfers that settled: a transfer the network rejected
//! leaves nothing behind. The amount is in the smallest units of the rule's
//! token, not in USD.
//!
//! The contract is shared: any smart account can install it. It has no admin
//! and no upgrade path. It never holds funds. It is not audited.
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractimpl, panic_with_error, symbol_short, Address, Env, TryFromVal, Vec,
};
use stellar_accounts::{
    policies::{
        spending_limit::{
            self, SpendingEntry, SpendingLimitAccountParams, SpendingLimitData, SpendingLimitError,
            SpendingLimitStorageKey, MAX_HISTORY_ENTRIES,
        },
        Policy,
    },
    smart_account::{ContextRule, Signer},
};

#[cfg(test)]
mod test;

#[contract]
pub struct KypDailyLimit;

#[contractimpl]
impl Policy for KypDailyLimit {
    type AccountParams = SpendingLimitAccountParams;

    /// Counts a token transfer against the window and rejects it when the
    /// window would pass the limit. Anything that is not `transfer` is
    /// rejected, so the rule cannot `approve` an allowance and sidestep the
    /// count.
    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        if authenticated_signers.is_empty() {
            panic_with_error!(e, SpendingLimitError::NotAllowed)
        }

        let amount = transfer_amount(e, &context);
        if amount < 0 {
            panic_with_error!(e, SpendingLimitError::LessThanZero)
        }
        // A zero transfer moves nothing and uses nothing of the window.
        if amount == 0 {
            return;
        }

        // Reads the data and extends its lifetime, as the library does.
        let mut data: SpendingLimitData =
            spending_limit::get_spending_limit_data(e, context_rule.id, &smart_account);
        let now = e.ledger().sequence();

        // Entries that left the window stop counting before the check.
        let cutoff = now.saturating_sub(data.period_ledgers);
        while let Some(entry) = data.spending_history.get(0) {
            if entry.ledger_sequence > cutoff {
                break;
            }
            data.cached_total_spent -= entry.amount;
            data.spending_history.pop_front();
        }

        if data.cached_total_spent + amount > data.spending_limit {
            panic_with_error!(e, SpendingLimitError::SpendingLimitExceeded)
        }
        if data.spending_history.len() >= MAX_HISTORY_ENTRIES {
            panic_with_error!(e, SpendingLimitError::HistoryCapacityExceeded)
        }

        data.spending_history.push_back(SpendingEntry { amount, ledger_sequence: now });
        data.cached_total_spent += amount;

        let key = SpendingLimitStorageKey::AccountContext(smart_account, context_rule.id);
        e.storage().persistent().set(&key, &data);
        // No event here on purpose: see the note at the top of this file.
    }

    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        spending_limit::install(e, &install_params, &context_rule, &smart_account)
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        spending_limit::uninstall(e, &context_rule, &smart_account)
    }
}

#[contractimpl]
impl KypDailyLimit {
    /// Changes the limit. Authorized by the smart account itself, which means
    /// by the owner's rule: the agent's rule only reaches the token.
    pub fn set_spending_limit(
        e: &Env,
        spending_limit: i128,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        spending_limit::set_spending_limit(e, spending_limit, &context_rule, &smart_account)
    }

    /// The limit, the window and the transfers the window holds.
    pub fn get_spending_limit_data(
        e: &Env,
        context_rule_id: u32,
        smart_account: Address,
    ) -> SpendingLimitData {
        spending_limit::get_spending_limit_data(e, context_rule_id, &smart_account)
    }
}

/// The amount of a `transfer(from, to, amount)` call. Any other call is rejected.
fn transfer_amount(e: &Env, context: &Context) -> i128 {
    if let Context::Contract(ContractContext { fn_name, args, .. }) = context {
        if fn_name == &symbol_short!("transfer") {
            if let Some(value) = args.get(2) {
                if let Ok(amount) = i128::try_from_val(e, &value) {
                    return amount;
                }
            }
        }
    }
    panic_with_error!(e, SpendingLimitError::NotAllowed)
}
