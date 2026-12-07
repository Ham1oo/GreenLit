# GreenLit

**Decentralized Crowdfunding Launchpad | Team 06 | Technical report**

Damir Ilfatovich Abuzarov (M3339) and Mikhail Nikolaevich Onyanov (M4237)

We built GreenLit so that backers can fund a creative project while its creator earns access to the money one milestone at a time. A Solidity contract holds the contributions, records each backer's share and enforces the payout and refund rules. Both team members wrote code and tested the platform.

## Funding and creator stakes

At publication, the creator sets a funding goal, a deadline and up to five milestones whose shares add up to 100%. The creator also declares how the work uses AI and deposits a stake based on the funding goal. A Human-Made project requires 2%, an AI-Assisted project 5% and an AI-Native project 10%. The first milestone of an AI-Native project can release at most 20% of the funds, limiting how much the creator can withdraw after the first review.

Backers send ETH to the contract through MetaMask. The contract records the amount contributed by each address, including repeat contributions. Reaching the goal leaves the funds in escrow. In version 2, the creator may close a fully funded campaign early. Once the deadline passes, anyone can submit the transaction that finalizes the outcome.

## Milestone review and withdrawal

For each milestone, the creator submits a link to the published result and a Keccak-256 hash of the file. The browser computes the hash locally. A backer can hash a downloaded copy to check whether its bytes match the submitted version. Quality, authorship and the accuracy of the AI declaration remain matters for human review.

Submission opens a two-minute review window in the demo. Each contributing address may object once per milestone. Its weight equals its total contribution. Objections representing strictly more than 30% of all contributed ETH cancel the campaign. Exactly 30% leaves it open.

After the window closes, anyone can submit a transaction to accept the milestone if the campaign is still successful. The contract credits the creator with the milestone's share of the actual amount raised. For a 0.10 ETH collection split 40/60, the credits are 0.04 and 0.06 ETH. The final milestone absorbs any rounding remainder in wei. The creator withdraws credited funds in a separate transaction and pays gas separately. Acceptance of the final milestone marks the campaign Completed and allows the creator to reclaim the stake.

## Three outcomes for the same project

**Successful delivery.** A Human-Made film sets a 0.10 ETH goal and a single 100% milestone. The creator deposits 0.002 ETH and two backers each contribute 0.05 ETH. After the creator submits the result and the review window closes below the cancellation threshold, acceptance credits 0.10 ETH. The creator withdraws that amount and separately reclaims the 0.002 ETH stake.

**Disputed delivery.** If one of those backers objects during the window, their 0.05 ETH represents 50% of contributions and triggers cancellation. Because no milestone has been credited, the refund pool is 0.100 + 0.002 = 0.102 ETH. Each backer can claim 0.051 ETH in a separate transaction. In a partially delivered project, previously credited amounts stay with the creator. Backers share the remaining uncredited funds and the stake in proportion to their contributions.

**Funding shortfall.** If the film raises only 0.02 ETH by its deadline, a finalization transaction marks it Failed. The backer can reclaim the full 0.02 ETH contribution, and the creator can reclaim the stake separately.

## Deployment and verification

The demo runs on a local Hardhat Ethereum-compatible network with chain ID 31337. The React client uses ethers.js and MetaMask to submit signed transactions to the node. The Go API reads contract state and events and uses SQLite for project descriptions, sessions and notifications. The accompanying deployment diagram shows these communication paths and the QA ports. Hardhat keeps chain state in memory, so restarting the node clears the demo campaigns.

A separate ERC-721 contract, SupporterPass, issues one non-transferable NFT per backer per successful campaign on request. The token records the campaign, the backer's number, their total contribution and their support tier.

Our recorded QA run created four campaigns with 16 confirmed transactions. The dispute example left 0.051 ETH available to each backer. The repository also contains contract tests for the exact 30% boundary, repeat contributions, milestone accounting, refunds and NFT claims. The transaction hashes for the four demo campaigns are in docs/early-settlement-qa/seed-results.json.

**Project repository** — <https://github.com/Ham1oo/GreenLit/tree/main>
