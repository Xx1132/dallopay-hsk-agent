// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/**
 * @title ReceiptRegistry
 * @notice Minimal, ownerless registry that anchors DalloPay settlement receipt hashes.
 *
 * A receipt is a canonical JSON document produced after an HSP payment reaches
 * `payment-finalized`. `receiptHash` is keccak256 over that canonical JSON, so anyone can
 * re-hash the receipt they hold and compare it with the value stored here.
 *
 * Design notes
 * - No owner, no pause, no upgradeability: anchoring is permissionless and the only state
 *   transition is "not anchored -> anchored", which is monotonic. Nothing can be overwritten
 *   or deleted afterwards, so an anchored receipt keeps proving exactly what it proved on day one.
 * - Duplicate anchoring of the same receiptHash is rejected (`DuplicateReceipt`). Re-anchoring a
 *   receipt is meaningless and would only allow event spam.
 * - The contract deliberately stores the payer, payee, raw amount and HSP flow id next to the
 *   hash: the hash alone proves integrity, these fields make the record readable without a
 *   second database.
 */
contract ReceiptRegistry {
    struct Receipt {
        bytes32 receiptHash;
        address payTo;
        address payer;
        uint256 amountRaw;
        string flowId;
        uint256 anchoredAt;
        address anchoredBy;
    }

    mapping(bytes32 => Receipt) private _receipts;
    mapping(bytes32 => bool) private _anchored;

    /// @notice Number of distinct receipts anchored so far.
    uint256 public totalAnchored;

    event ReceiptAnchored(
        bytes32 indexed receiptHash,
        address indexed payTo,
        address indexed payer,
        uint256 amountRaw,
        string flowId,
        uint256 anchoredAt,
        address anchoredBy
    );

    error ZeroHash();
    error DuplicateReceipt(bytes32 receiptHash);
    error ZeroAddress();
    error EmptyFlowId();

    /**
     * @notice Anchor a settlement receipt. Anyone may call it; a hash can be anchored once.
     * @param receiptHash keccak256 of the canonical receipt JSON
     * @param payTo seller wallet that received the payment
     * @param payer wallet that signed the HSP payment mandate
     * @param amountRaw token amount in the token's smallest unit
     * @param flowId HSP flow id the receipt belongs to
     */
    function anchorReceipt(
        bytes32 receiptHash,
        address payTo,
        address payer,
        uint256 amountRaw,
        string calldata flowId
    ) external returns (bool) {
        if (receiptHash == bytes32(0)) revert ZeroHash();
        if (_anchored[receiptHash]) revert DuplicateReceipt(receiptHash);
        if (payTo == address(0) || payer == address(0)) revert ZeroAddress();
        if (bytes(flowId).length == 0) revert EmptyFlowId();

        _anchored[receiptHash] = true;
        _receipts[receiptHash] = Receipt({
            receiptHash: receiptHash,
            payTo: payTo,
            payer: payer,
            amountRaw: amountRaw,
            flowId: flowId,
            anchoredAt: block.timestamp,
            anchoredBy: msg.sender
        });
        unchecked {
            totalAnchored += 1;
        }

        emit ReceiptAnchored(receiptHash, payTo, payer, amountRaw, flowId, block.timestamp, msg.sender);
        return true;
    }

    /// @notice True when this receipt hash has already been anchored.
    function isAnchored(bytes32 receiptHash) external view returns (bool) {
        return _anchored[receiptHash];
    }

    /// @notice Full anchored record for a receipt hash.
    function getReceipt(bytes32 receiptHash) external view returns (Receipt memory) {
        return _receipts[receiptHash];
    }

    /// @notice Convenience check used by the verification CLI: hash + terms must match.
    function verifyReceipt(
        bytes32 receiptHash,
        address payTo,
        address payer,
        uint256 amountRaw
    ) external view returns (bool) {
        if (!_anchored[receiptHash]) return false;
        Receipt storage r = _receipts[receiptHash];
        return r.payTo == payTo && r.payer == payer && r.amountRaw == amountRaw;
    }
}
