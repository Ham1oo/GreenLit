// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

import {GreenLit} from "../GreenLit.sol";

// Test recipient that can decline ETH, then retry the same refund.
contract RefundWallet {
    bool public accepting;
    GreenLit private immutable greenLit;

    constructor(GreenLit campaignContract) {
        greenLit = campaignContract;
    }

    function contribute(uint256 id) external payable {
        greenLit.contribute{value: msg.value}(id);
    }

    function requestRefund(uint256 id) external {
        greenLit.refund(id);
    }

    function acceptPayments() external {
        accepting = true;
    }

    receive() external payable {
        require(accepting, "Payment declined");
    }
}
