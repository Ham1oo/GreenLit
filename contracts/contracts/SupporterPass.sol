// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

contract SupporterPass is ERC721 {
    using Strings for uint256;

    enum Tier { None, Bronze, Silver, Gold }
    struct Pass {
        uint256 campaignId;
        uint256 number;
        uint256 contribution;
        Tier tier;
    }

    address public immutable greenLit;
    uint256 private lastId;
    mapping(uint256 => Pass) public passes;

    constructor() ERC721("GreenLit Supporter Pass", "GLPASS") {
        greenLit = msg.sender;
    }

    function mint(address backer, Pass calldata pass) external returns (uint256 tokenId) {
        require(msg.sender == greenLit, "GreenLit only");
        tokenId = ++lastId;
        passes[tokenId] = pass;
        _safeMint(backer, tokenId);
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        require(_ownerOf(tokenId) == address(0), "Pass is non-transferable");
        return super._update(to, tokenId, auth);
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        Pass storage p = passes[tokenId];
        string memory tier = p.tier == Tier.Gold ? "Gold" : p.tier == Tier.Silver ? "Silver" : "Bronze";
        bytes memory json = abi.encodePacked(
            '{"name":"Founding Supporter #', p.number.toString(), '","attributes":[',
            '{"trait_type":"Campaign","value":"', p.campaignId.toString(), '"},',
            '{"trait_type":"Contribution (wei)","value":"', p.contribution.toString(), '"},',
            '{"trait_type":"Tier","value":"', tier, '"}]}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(json));
    }
}
