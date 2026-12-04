// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SupporterPass} from "./SupporterPass.sol";

contract GreenLit is ReentrancyGuard {
    enum Origin { HumanMade, AIAssisted, AINative }
    enum Status { Active, Successful, Failed, Cancelled, Completed }
    enum CloseReason { Open, Deadline, Early }
    enum DisputeReason { MissingMaterial, LabelMismatch, Other }

    uint256 private constant BPS = 10_000;
    uint256 public constant PROOF_PERIOD = 1 days;
    uint256 public constant DISPUTE_PERIOD = 2 minutes;

    struct Campaign {
        address author;
        uint256 goal;
        uint64 deadline;
        bytes32 metadataHash;
        uint256 raised;
        uint256 stake;
        uint256 backers;
        Milestone[] milestones;
    }

    struct Terms {
        Origin origin;
        uint256 silverThreshold;
        uint256 goldThreshold;
    }

    struct Milestone {
        uint16 share;
        string uri;
        bytes32 fileHash;
        uint256 disputedWeight;
        mapping(address => bool) disputed;
    }

    struct Settlement {
        Status status;
        uint8 currentMilestone; // zero-based, advances only on release
        uint256 proofDue;
        uint256 windowEnd; // zero while waiting for a proof
        uint256 released; // lifetime unconditional credits, including withdrawals
        uint256 withdrawable;
        uint256 refundPool;
        uint256 refundBase;
        uint256 refunded;
        uint256 claimants;
    }

    struct Supporter {
        uint256 number;
        uint256 invitations;
        address referrer;
        uint256 tokenId;
    }

    SupporterPass public immutable supporterPass = new SupporterPass();
    uint256 public campaignCount;
    mapping(address => mapping(bytes32 => bool)) private published;
    mapping(uint256 => mapping(address => Supporter)) private supporters;
    mapping(uint256 => Campaign) private campaigns;
    mapping(uint256 => Terms) public terms;
    mapping(uint256 => Settlement) public settlements;
    mapping(uint256 => mapping(address => uint256)) private contributions;
    mapping(uint256 => mapping(address => bool)) public refundClaimed;

    event CampaignCreated(uint256 indexed id, address indexed author, bytes32 metadataHash);
    event Contributed(uint256 indexed id, address indexed backer, uint256 amount);
    event Referred(uint256 indexed id, address indexed referrer, address indexed backer);
    event PassClaimed(uint256 indexed id, address indexed backer, uint256 tokenId);
    struct FundingClosure {
        uint256 fundingClosedAt;
        CloseReason reason;
        uint256 finalRaised;
    }
    mapping(uint256 => FundingClosure) public fundingClosures;
    function contractVersion() external pure returns (uint256) { return 2; }
    event FundingClosed(uint256 indexed id, uint256 fundingClosedAt, CloseReason reason, uint256 finalRaised);

    event Finalized(uint256 indexed id, Status status);
    event ProofSubmitted(uint256 indexed id, uint8 indexed milestone, string uri, bytes32 fileHash, uint256 windowEnd);
    event Disputed(uint256 indexed id, uint8 indexed milestone, address indexed backer, DisputeReason reason, uint256 weight);
    event MilestoneReleased(uint256 indexed id, uint8 indexed milestone, uint256 amount, Status status);
    event Cancelled(uint256 indexed id, uint8 indexed milestone, uint256 refundPool, uint256 refundBase);
    event Refunded(uint256 indexed id, address indexed backer, uint256 amount);
    event StakeWithdrawn(uint256 indexed id, address indexed author, uint256 amount);
    event ReleasedWithdrawn(uint256 indexed id, address indexed author, uint256 amount);

    function requiredStake(uint256 goal, Origin origin) public pure returns (uint256) {
        uint256 rate = origin == Origin.HumanMade ? 2 : origin == Origin.AIAssisted ? 5 : 10;
        return Math.mulDiv(goal, rate, 100, Math.Rounding.Ceil);
    }

    function createCampaign(
        uint256 goal, uint64 deadline, bytes32 metadataHash, Origin origin,
        uint16[] calldata shares, uint256 silverThreshold, uint256 goldThreshold
    ) external payable returns (uint256 id) {
        require(goal > 0, "Goal must be positive");
        require(deadline > block.timestamp, "Deadline must be in the future");
        require(metadataHash != bytes32(0), "Missing metadata hash");
        require(shares.length > 0 && shares.length <= 5, "Invalid milestone count");
        require(origin != Origin.AINative || shares[0] <= 2000, "AI-Native first share exceeds 20%");
        require(silverThreshold > 0 && goldThreshold > silverThreshold, "Invalid thresholds");
        require(msg.value == requiredStake(goal, origin), "Incorrect stake");
        require(!published[msg.sender][metadataHash], "Draft already published");
        published[msg.sender][metadataHash] = true;
        id = ++campaignCount;
        Campaign storage c = campaigns[id];
        c.author = msg.sender;
        c.goal = goal;
        c.deadline = deadline;
        c.metadataHash = metadataHash;
        c.stake = msg.value;
        terms[id] = Terms(origin, silverThreshold, goldThreshold);
        uint256 sum;
        for (uint256 i; i < shares.length; ++i) {
            require(shares[i] > 0, "Zero milestone share");
            c.milestones.push().share = shares[i];
            sum += shares[i];
        }
        require(sum == BPS, "Invalid total shares");
        emit CampaignCreated(id, msg.sender, metadataHash);
    }

    function contribute(uint256 id) external payable {
        _contribute(id, address(0));
    }

    function contributeWithReferral(uint256 id, address referrer) external payable {
        require(referrer != msg.sender, "Self-referral");
        _contribute(id, referrer);
    }

    function _contribute(uint256 id, address referrer) private {
        Campaign storage c = campaigns[id];
        require(c.author != address(0), "Unknown campaign");
        require(block.timestamp < c.deadline && settlements[id].status == Status.Active, "Funding closed");
        require(msg.sender != c.author, "Author cannot contribute");
        require(msg.value > 0, "Contribution must be positive");
        if (contributions[id][msg.sender] == 0) {
            Supporter storage first = supporters[id][msg.sender];
            first.number = ++c.backers;
            if (referrer != address(0)) {
                first.referrer = referrer;
                ++supporters[id][referrer].invitations;
                emit Referred(id, referrer, msg.sender);
            }
        }
        contributions[id][msg.sender] += msg.value;
        c.raised += msg.value;
        emit Contributed(id, msg.sender, msg.value);
    }

    function finalize(uint256 id) external {
        Campaign storage c = campaigns[id];
        Settlement storage s = settlements[id];
        require(c.author != address(0), "Unknown campaign");
        require(s.status == Status.Active, "Already finalized");
        require(block.timestamp >= c.deadline, "Funding open");
        if (c.raised >= c.goal) {
            s.status = Status.Successful;
            s.proofDue = uint256(c.deadline) + PROOF_PERIOD;
        } else {
            s.status = Status.Failed;
        }
        fundingClosures[id] = FundingClosure(block.timestamp, CloseReason.Deadline, c.raised);
        emit FundingClosed(id, block.timestamp, CloseReason.Deadline, c.raised);
        emit Finalized(id, s.status);
    }

    function finalizeEarly(uint256 id) external {
        Campaign storage c = campaigns[id];
        Settlement storage s = settlements[id];
        require(c.author != address(0), "Unknown campaign");
        require(msg.sender == c.author, "Author only");
        require(s.status == Status.Active, "Already finalized");
        require(block.timestamp < c.deadline, "Use finalize after deadline");
        require(c.raised >= c.goal, "Goal not reached");
        s.status = Status.Successful;
        s.proofDue = block.timestamp + PROOF_PERIOD;
        fundingClosures[id] = FundingClosure(block.timestamp, CloseReason.Early, c.raised);
        emit FundingClosed(id, block.timestamp, CloseReason.Early, c.raised);
        emit Finalized(id, s.status);
    }

    function _tier(uint256 id, uint256 amount) private view returns (SupporterPass.Tier) {
        if (amount == 0) return SupporterPass.Tier.None;
        if (amount >= terms[id].goldThreshold) return SupporterPass.Tier.Gold;
        if (amount >= terms[id].silverThreshold) return SupporterPass.Tier.Silver;
        return SupporterPass.Tier.Bronze;
    }

    function getSupporter(uint256 id, address viewer) external view returns (
        uint256 backers, uint256 number, uint256 invitations, address referrer, uint256 tokenId, SupporterPass.Tier tier
    ) {
        Supporter storage p = supporters[id][viewer];
        backers = campaigns[id].backers;
        number = p.number;
        invitations = p.invitations;
        referrer = p.referrer;
        tokenId = p.tokenId;
        tier = _tier(id, contributions[id][viewer]);
    }

    function claimPass(uint256 id) external nonReentrant returns (uint256 tokenId) {
        Status status = settlements[id].status;
        require(status == Status.Successful || status == Status.Completed, "Pass unavailable");
        uint256 amount = contributions[id][msg.sender];
        require(amount > 0, "No contribution");
        Supporter storage p = supporters[id][msg.sender];
        require(p.tokenId == 0, "Pass already claimed");
        tokenId = supporterPass.mint(msg.sender, SupporterPass.Pass(id, p.number, amount, _tier(id, amount)));
        p.tokenId = tokenId;
        emit PassClaimed(id, msg.sender, tokenId);
    }

    function submitProof(uint256 id, uint8 milestone, string calldata uri, bytes32 fileHash) external {
        Campaign storage c = campaigns[id];
        Settlement storage s = settlements[id];
        require(msg.sender == c.author, "Author only");
        require(s.status == Status.Successful && s.windowEnd == 0, "Awaiting proof required");
        require(milestone == s.currentMilestone, "Wrong milestone");
        require(block.timestamp < s.proofDue, "Proof overdue");
        require(bytes(uri).length != 0 && fileHash != bytes32(0), "Missing proof");
        Milestone storage m = c.milestones[milestone];
        m.uri = uri;
        m.fileHash = fileHash;
        s.windowEnd = block.timestamp + DISPUTE_PERIOD;
        emit ProofSubmitted(id, milestone, uri, fileHash, s.windowEnd);
    }

    function dispute(uint256 id, uint8 milestone, DisputeReason reason) external {
        Settlement storage s = settlements[id];
        require(s.status == Status.Successful && s.windowEnd != 0 && block.timestamp < s.windowEnd, "Window closed");
        require(milestone == s.currentMilestone, "Wrong milestone");
        Campaign storage c = campaigns[id];
        Milestone storage m = c.milestones[milestone];
        uint256 weight = contributions[id][msg.sender];
        require(weight > 0, "No contribution");
        require(!m.disputed[msg.sender], "Already disputed");
        m.disputed[msg.sender] = true;
        m.disputedWeight += weight;
        emit Disputed(id, milestone, msg.sender, reason, weight);
        if (m.disputedWeight > Math.mulDiv(c.raised, 30, 100)) _cancel(id, c, s);
    }

    function releaseMilestone(uint256 id, uint8 milestone) external {
        Campaign storage c = campaigns[id];
        Settlement storage s = settlements[id];
        require(s.status == Status.Successful && s.windowEnd != 0, "No open milestone");
        require(milestone == s.currentMilestone, "Wrong milestone");
        require(block.timestamp >= s.windowEnd, "Window open");
        ++s.currentMilestone;
        s.windowEnd = 0;
        uint256 amount;
        if (s.currentMilestone == c.milestones.length) {
            amount = c.raised - s.released;
            s.status = Status.Completed;
            s.proofDue = 0;
        } else {
            amount = Math.mulDiv(c.raised, c.milestones[milestone].share, BPS);
            s.proofDue = block.timestamp + PROOF_PERIOD;
        }
        s.released += amount;
        s.withdrawable += amount;
        emit MilestoneReleased(id, milestone, amount, s.status);
    }

    function cancelIfStalled(uint256 id) external {
        Settlement storage s = settlements[id];
        require(s.status == Status.Successful && s.windowEnd == 0, "Awaiting proof required");
        require(block.timestamp >= s.proofDue, "Proof still due");
        _cancel(id, campaigns[id], s);
    }

    function _cancel(uint256 id, Campaign storage c, Settlement storage s) private {
        s.status = Status.Cancelled;
        s.refundPool = c.raised - s.released + c.stake;
        s.refundBase = c.raised;
        c.stake = 0;
        emit Cancelled(id, s.currentMilestone, s.refundPool, s.refundBase);
    }

    function refundAmount(uint256 id, address backer) public view returns (uint256) {
        uint256 contribution = contributions[id][backer];
        if (contribution == 0 || refundClaimed[id][backer]) return 0;
        Settlement storage s = settlements[id];
        if (s.status == Status.Failed) return contribution;
        if (s.status != Status.Cancelled) return 0;
        if (s.claimants + 1 == campaigns[id].backers) return s.refundPool - s.refunded;
        return Math.mulDiv(contribution, s.refundPool, s.refundBase);
    }

    function refund(uint256 id) external nonReentrant {
        Settlement storage s = settlements[id];
        require(s.status == Status.Failed || s.status == Status.Cancelled, "Refund unavailable");
        require(contributions[id][msg.sender] > 0, "No contribution");
        require(!refundClaimed[id][msg.sender], "Already refunded");
        uint256 amount = refundAmount(id, msg.sender);
        refundClaimed[id][msg.sender] = true;
        ++s.claimants;
        s.refunded += amount;
        emit Refunded(id, msg.sender, amount);
        if (amount > 0) _pay(amount);
    }

    function withdrawStake(uint256 id) external nonReentrant {
        Campaign storage c = campaigns[id];
        Status status = settlements[id].status;
        require(msg.sender == c.author, "Author only");
        require((status == Status.Failed || status == Status.Completed) && c.stake > 0, "Stake unavailable");
        uint256 amount = c.stake;
        c.stake = 0;
        emit StakeWithdrawn(id, msg.sender, amount);
        _pay(amount);
    }

    function withdrawReleased(uint256 id) external nonReentrant {
        Settlement storage s = settlements[id];
        require(msg.sender == campaigns[id].author, "Author only");
        uint256 amount = s.withdrawable;
        require(amount > 0, "Nothing to withdraw");
        s.withdrawable = 0;
        emit ReleasedWithdrawn(id, msg.sender, amount);
        _pay(amount);
    }

    function _pay(uint256 amount) private {
        (bool sent,) = msg.sender.call{value: amount}("");
        require(sent, "ETH transfer failed");
    }

    function getCampaign(uint256 id) external view returns (
        address author, uint256 goal, uint64 deadline, bytes32 metadataHash, uint256 raised
    ) {
        Campaign storage c = campaigns[id];
        return (c.author, c.goal, c.deadline, c.metadataHash, c.raised);
    }

    function getBackerInfo(uint256 id, address backer) external view returns (uint256) {
        return contributions[id][backer];
    }

    function getMilestone(uint256 id, uint256 index) external view returns (
        uint16 share, string memory uri, bytes32 fileHash, uint256 disputedWeight
    ) {
        Milestone storage m = campaigns[id].milestones[index];
        return (m.share, m.uri, m.fileHash, m.disputedWeight);
    }

    function milestoneCount(uint256 id) external view returns (uint256) {
        return campaigns[id].milestones.length;
    }

    // A single snapshot supplies the action panel, including a valid zero-wei claim.
    function getSettlement(uint256 id, address viewer) external view returns (
        Status status, uint8 milestone, uint256 proofDue, uint256 windowEnd, uint256 withdrawable,
        uint256 stake, uint256 refundWei, bool canRefund, bool hasDisputed
    ) {
        Campaign storage c = campaigns[id];
        Settlement storage s = settlements[id];
        status = s.status;
        milestone = s.currentMilestone;
        canRefund = (status == Status.Failed || status == Status.Cancelled)
            && contributions[id][viewer] > 0 && !refundClaimed[id][viewer];
        hasDisputed = status == Status.Successful && c.milestones[milestone].disputed[viewer];
        proofDue = s.proofDue;
        windowEnd = s.windowEnd;
        withdrawable = s.withdrawable;
        stake = c.stake;
        refundWei = refundAmount(id, viewer);
    }
}
