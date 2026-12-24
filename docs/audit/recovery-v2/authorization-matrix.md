# Authorization matrix

**Owner** means a valid signature of the current owner key. **Veto** is a transaction from the veto key. **Quorum** is transactions from guardians up to the threshold. **Anyone** needs no permission.

## Before and after

| Action | Deployed contracts | V0.2 draft | Recovery V2 |
|---|---|---|---|
| Send assets, sign as the account | Owner, not frozen | Same | Same |
| Replace the owner key by rotation | Owner and proof of the new key, not in a guardian freeze | Same | Same, and the new key is neither veto key nor guardian |
| Approve another validator | Owner, two days | Same | Same |
| Freeze | Owner, or quorum | Same | Same |
| Lift an owner freeze | Owner, or quorum | Same | Same |
| Lift a guardian freeze | Quorum | Quorum, or owner **and** veto | Same as the draft |
| **Change guardians or threshold** | **Owner, at once** | **Owner, after 48 h of silence**; at once with veto or quorum | **Owner and veto, or owner and quorum** |
| **Change the veto key** | No veto key | **Owner, after 48 h of silence**; at once with quorum | **Owner and quorum** |
| Propose or support a recovery | Guardian | Guardian | Guardian |
| **Execute a recovery** | Anyone, after quorum and delay | Anyone, after quorum and delay: **silence of the veto key is enough** | Anyone, after quorum, **confirmation by the veto key** and delay |
| Execute a recovery without the veto key | Always | Always | Only after 30 to 180 days without a sign of life from either key. Can be turned off. |
| **Stop a recovery** | **Owner**, or quorum | Veto, or quorum | Veto, or quorum |
| Postpone a recovery by guardians alone | – | – | Any message signed by the owner key, or the veto key by refusing a proposal or by a sign of life |
| Change delays | Nobody | Nobody | Nobody |
| Upgrade, admin, pause for all accounts | Does not exist | Does not exist | Does not exist |

"Owner and veto" can also change the veto key: whoever holds both may choose any new policy.

What this means for one compromised party:

| Alone, can it … | Deployed | V0.2 draft | Recovery V2 |
|---|---|---|---|
| Owner key: remove the guardians | **Yes, at once** | **Yes, after 48 h** | No |
| Owner key: replace the veto key | – | **Yes, after 48 h** | No |
| Owner key: block recovery for ever | **Yes** | No, unless it wins the 48 h | No |
| Veto key: change anything | – | No | No |
| Veto key: block recovery for ever | – | Until it is replaced | Until owner and quorum replace it |
| Quorum: take the account | After the delay, if nobody cancels | **After the delay, if nobody looks** | No. With the exception above after 30 days or more of silence |
| Quorum: hold the account frozen | **Yes** | No | No |
| Half of an even number of guardians: undo the other half | **Yes** | **Yes** | No |

## Recovery V2 in full

Every function that changes state. Everything not listed is refused.

| Function | Owner's signature | Sender | No freeze | Owner freeze | Guardian freeze |
|---|---|---|:-:|:-:|:-:|
| `executeSigned` | Needed | Anyone | ✓ | – | – |
| `executeBatchSigned` | Needed | Anyone | ✓ | – | – |
| `rotateValidator` | Needed, and one by the new key | Anyone | ✓ | ✓ | – |
| `approveValidator` | Needed | Anyone | ✓ | ✓ | – |
| `setFrozen` | Needed | Anyone | ✓ | ✓ | – |
| `signOfLife` | Needed, unless the veto key sends it | Anyone | ✓ | ✓ | ✓ |
| `approvePolicyChange` | Needed | Veto key, or each guardian of a quorum | ✓ | ✓ | ✓ |
| `voteFreeze(true)` | | Guardian | ✓ | ✓ | – |
| `voteFreeze(false)` | | Guardian | – | ✓ | ✓ |
| `proposeRecovery` | | Guardian | ✓ | ✓ | ✓ |
| `approveRecovery` | | Guardian | ✓ | ✓ | ✓ |
| `voteCancelRecovery` | | Guardian | ✓ | ✓ | ✓ |
| `confirmRecovery` | | Veto key | ✓ | ✓ | ✓ |
| `vetoRecovery` | | Veto key | ✓ | ✓ | ✓ |
| `executeRecovery` | | Anyone, when it is due | ✓ | ✓ | ✓ |
| `initialize` | | Factory, once, while creating the account | – | – | – |

The factory's `createAccount` can be called by anyone. The address depends on the whole configuration, so nobody can create another account at an address that an owner was shown.

## How it is tested

[AuthorizationV2.t.sol](../../../contracts/test/prototype/AuthorizationV2.t.sol) contains the table above as code. It tries 17 actions with 6 kinds of sender, 6 kinds of signature and 3 freeze states, 1,836 combinations, and fails if one works that should not, or the other way round. Another test counts the functions in the compiled contract, so a new function without a row fails.

[Findings.t.sol](../../../contracts/test/prototype/Findings.t.sol) shows the bold entries of the first two columns.
