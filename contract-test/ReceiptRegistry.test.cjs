/**
 * ReceiptRegistry contract tests.
 *
 * These run against Hardhat's in-process EVM. They talk to it through hre.network.provider with
 * viem's ABI encoding instead of hardhat-ethers, so the suite has no plugin dependency: the same
 * ABI/bytecode that scripts/deploy.ts uses for HashKey Chain is what gets exercised here.
 */
const { expect } = require("chai");
const hre = require("hardhat");
const {
  encodeDeployData,
  encodeFunctionData,
  decodeFunctionResult,
  decodeEventLog,
  encodeErrorResult,
  keccak256,
  toHex,
  zeroHash,
  zeroAddress,
} = require("viem");

const artifact = require("../artifacts/contracts/ReceiptRegistry.sol/ReceiptRegistry.json");
const ABI = artifact.abi;

const HASH_A = keccak256(toHex("dallopay.receipt/1:A"));
const HASH_B = keccak256(toHex("dallopay.receipt/1:B"));

const rpc = (method, params) => hre.network.provider.request({ method, params });

async function deploy() {
  const accounts = await rpc("eth_accounts");
  const data = encodeDeployData({ abi: ABI, bytecode: artifact.bytecode, args: [] });
  const hash = await rpc("eth_sendTransaction", [{ from: accounts[0], data }]);
  const receipt = await rpc("eth_getTransactionReceipt", [hash]);
  return { address: receipt.contractAddress, accounts };
}

async function read(address, functionName, args = []) {
  const data = encodeFunctionData({ abi: ABI, functionName, args });
  const res = await rpc("eth_call", [{ to: address, data }, "latest"]);
  return decodeFunctionResult({ abi: ABI, functionName, data: res });
}

async function write(address, from, functionName, args = []) {
  const data = encodeFunctionData({ abi: ABI, functionName, args });
  const hash = await rpc("eth_sendTransaction", [{ from, to: address, data }]);
  const receipt = await rpc("eth_getTransactionReceipt", [hash]);
  return { hash, receipt };
}

function revertData(err) {
  if (!err) return "";
  if (typeof err.data === "string") return err.data;
  if (err.data && typeof err.data.data === "string") return err.data.data;
  const m = String(err.message || "").match(/0x[0-9a-fA-F]{8,}/);
  return m ? m[0] : "";
}

async function expectRevert(fn, errorName, args = []) {
  const expected = encodeErrorResult({ abi: ABI, errorName, args });
  const selector = expected.slice(0, 10);
  let err = null;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  expect(err, `expected revert ${errorName}`).to.not.equal(null);
  const data = revertData(err);
  expect(data.slice(0, 10).toLowerCase(), `revert selector should be ${errorName}`).to.equal(
    selector.toLowerCase()
  );
  if (args.length) expect(data.toLowerCase()).to.equal(expected.toLowerCase());
}

describe("ReceiptRegistry", () => {
  it("anchors a receipt hash and stores the terms", async () => {
    const { address, accounts } = await deploy();
    const [anchorer, payer, payTo] = accounts;
    const amount = 1000000n; // 1.00 token at 6 decimals

    const { receipt } = await write(address, anchorer, "anchorReceipt", [
      HASH_A,
      payTo,
      payer,
      amount,
      "flow-abc",
    ]);
    expect(receipt.status).to.equal("0x1");

    const log = decodeEventLog({ abi: ABI, data: receipt.logs[0].data, topics: receipt.logs[0].topics });
    expect(log.eventName).to.equal("ReceiptAnchored");
    expect(log.args.receiptHash).to.equal(HASH_A);
    expect(log.args.payTo.toLowerCase()).to.equal(payTo.toLowerCase());
    expect(log.args.payer.toLowerCase()).to.equal(payer.toLowerCase());
    expect(log.args.amountRaw).to.equal(amount);
    expect(log.args.flowId).to.equal("flow-abc");
    expect(Number(log.args.anchoredAt)).to.be.greaterThan(0);

    expect(await read(address, "isAnchored", [HASH_A])).to.equal(true);
    expect(await read(address, "totalAnchored")).to.equal(1n);

    const r = await read(address, "getReceipt", [HASH_A]);
    expect(r.receiptHash).to.equal(HASH_A);
    expect(r.payTo.toLowerCase()).to.equal(payTo.toLowerCase());
    expect(r.payer.toLowerCase()).to.equal(payer.toLowerCase());
    expect(r.amountRaw).to.equal(amount);
    expect(r.flowId).to.equal("flow-abc");
    expect(r.anchoredBy.toLowerCase()).to.equal(anchorer.toLowerCase());
  });

  it("rejects anchoring the same receipt hash twice (duplicate prevention)", async () => {
    const { address, accounts } = await deploy();
    const [anchorer, payer, payTo] = accounts;
    await write(address, anchorer, "anchorReceipt", [HASH_A, payTo, payer, 1n, "flow-abc"]);

    await expectRevert(
      () => write(address, anchorer, "anchorReceipt", [HASH_A, payTo, payer, 1n, "flow-abc"]),
      "DuplicateReceipt",
      [HASH_A]
    );
    // same hash, different terms: still a duplicate - the hash is the identity
    await expectRevert(
      () => write(address, accounts[3], "anchorReceipt", [HASH_A, payer, payTo, 99n, "flow-other"]),
      "DuplicateReceipt",
      [HASH_A]
    );

    expect(await read(address, "totalAnchored")).to.equal(1n);
  });

  it("rejects a zero hash, zero addresses and an empty flow id", async () => {
    const { address, accounts } = await deploy();
    const [anchorer, payer, payTo] = accounts;

    await expectRevert(
      () => write(address, anchorer, "anchorReceipt", [zeroHash, payTo, payer, 1n, "f"]),
      "ZeroHash"
    );
    await expectRevert(
      () => write(address, anchorer, "anchorReceipt", [HASH_A, zeroAddress, payer, 1n, "f"]),
      "ZeroAddress"
    );
    await expectRevert(
      () => write(address, anchorer, "anchorReceipt", [HASH_A, payTo, zeroAddress, 1n, "f"]),
      "ZeroAddress"
    );
    await expectRevert(
      () => write(address, anchorer, "anchorReceipt", [HASH_A, payTo, payer, 1n, ""]),
      "EmptyFlowId"
    );
  });

  it("verifyReceipt matches hash + terms", async () => {
    const { address, accounts } = await deploy();
    const [anchorer, payer, payTo] = accounts;
    await write(address, anchorer, "anchorReceipt", [HASH_B, payTo, payer, 42n, "flow-b"]);

    expect(await read(address, "verifyReceipt", [HASH_B, payTo, payer, 42n])).to.equal(true);
    expect(await read(address, "verifyReceipt", [HASH_B, payTo, payer, 43n])).to.equal(false);
    expect(await read(address, "verifyReceipt", [HASH_B, payer, payTo, 42n])).to.equal(false);
    expect(await read(address, "verifyReceipt", [HASH_A, payTo, payer, 42n])).to.equal(false);
  });

  it("is permissionless and append-only across callers", async () => {
    const { address, accounts } = await deploy();
    const [anchorer, payer, payTo, other] = accounts;

    await write(address, anchorer, "anchorReceipt", [HASH_A, payTo, payer, 1n, "flow-a"]);
    await write(address, other, "anchorReceipt", [HASH_B, payTo, payer, 2n, "flow-b"]);

    expect(await read(address, "totalAnchored")).to.equal(2n);
    const a = await read(address, "getReceipt", [HASH_A]);
    expect(a.amountRaw).to.equal(1n);
    expect(a.anchoredBy.toLowerCase()).to.equal(anchorer.toLowerCase());
    const b = await read(address, "getReceipt", [HASH_B]);
    expect(b.anchoredBy.toLowerCase()).to.equal(other.toLowerCase());
  });
});
