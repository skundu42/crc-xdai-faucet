import {
  createPublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  getAddress,
  http,
  isAddress,
  parseAbi,
  parseUnits,
} from 'viem';
import { onWalletChange, sendTransactions } from '@aboutcircles/miniapp-sdk';

const HUB_ADDRESS = '0xc12C1E50ABB450d6205Ea2C3Fa861b3B834d13e8';
const FAUCET_ADDRESS = getAddress('0xbBD0173aafB8b52d6910DD3836dCFE85fc25CA8a');
const TOKEN_AVATAR_ADDRESS = getAddress('0xc19bc204eb1c1d5b3fe500e5e5dfabab625f286c');
const TOKEN_ID = BigInt(TOKEN_AVATAR_ADDRESS);
const RPC_URL = 'https://rpc.aboutcircles.com/';
const CAP = 10n ** 18n;
const PRICE = 10n ** 16n;
const MAX_PAYOUT = CAP; // 1 xDAI
const MAX_CRC = MAX_PAYOUT * CAP / PRICE; // CRC amount that yields exactly 1 xDAI
const AUTO_MINT_BUFFER_BPS = 500n; // 5%
const MIN_AUTO_MINT_BUFFER = parseUnits('0.01', 18);

const hubAbi = parseAbi([
  'function isHuman(address avatar) view returns (bool)',
  'function isTrusted(address truster, address trustee) view returns (bool)',
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function groupMint(address _group, address[] _collateralAvatars, uint256[] _amounts, bytes _data)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)',
]);

const faucetAbi = parseAbi([
  'function accountXDAIClaimed(address avatar) view returns (uint256)',
]);

const connectionBadgeEl = document.getElementById('connectionBadge');
const resultEl = document.getElementById('result');
const claimBtn = document.getElementById('claimBtn');
const crcAmountInput = document.getElementById('crcAmount');
const recipientInput = document.getElementById('recipient');
const estimateHintEl = document.getElementById('estimateHint');

let connectedAddress = null;
let amountExceedsCap = false;
let isHuman = null; // null = unknown, true/false after check
let claimedAmount = 0n; // cumulative xDAI already claimed
let remainingCap = CAP; // xDAI still claimable
let preflight = null; // promise for in-flight preflight check

function getClient() {
  return createPublicClient({
    transport: http(RPC_URL),
  });
}

function showResult(type, text) {
  resultEl.className = `result ${type} show`;
  resultEl.innerHTML = text;
}

function setStatus() {
  if (connectedAddress) {
    if (isHuman === false) {
      connectionBadgeEl.className = 'connection-badge disconnected';
      connectionBadgeEl.textContent = 'Not a Circles human';
    } else if (remainingCap <= 0n) {
      connectionBadgeEl.className = 'connection-badge disconnected';
      connectionBadgeEl.textContent = 'Cap reached';
    } else {
      connectionBadgeEl.className = 'connection-badge connected';
      connectionBadgeEl.textContent = 'Connected';
    }
  } else {
    connectionBadgeEl.className = 'connection-badge disconnected';
    connectionBadgeEl.textContent = 'Not connected';
  }
  const eligible = connectedAddress && isHuman === true && remainingCap > 0n;
  claimBtn.disabled = !eligible || amountExceedsCap;
}

function decodeError(error) {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return error;
  if (error.shortMessage) return error.shortMessage;
  if (error.message) return error.message;
  return String(error);
}

function updateEstimatedPayout() {
  const raw = crcAmountInput.value.trim();
  if (!raw || raw === '0') {
    amountExceedsCap = false;
    estimateHintEl.textContent = 'Estimated payout: 0 xDAI';
    estimateHintEl.classList.remove('hint-error');
    setStatus();
    return;
  }

  try {
    const value = parseUnits(raw, 18);
    const maxCrcForRemaining = remainingCap * CAP / PRICE;
    const amountOut = value * PRICE / CAP;
    const cappedPayout = amountOut > remainingCap ? remainingCap : amountOut;
    amountExceedsCap = value > maxCrcForRemaining || value <= 0n;
    if (value <= 0n) {
      estimateHintEl.textContent = 'Amount must be greater than 0';
      estimateHintEl.classList.add('hint-error');
    } else if (remainingCap <= 0n) {
      estimateHintEl.textContent = 'You have reached the 1 xDAI claim cap.';
      estimateHintEl.classList.add('hint-error');
    } else if (value > maxCrcForRemaining) {
      estimateHintEl.textContent = `Exceeds remaining cap. Max CRC: ${formatAmount(maxCrcForRemaining)} (${formatAmount(remainingCap)} xDAI left)`;
      estimateHintEl.classList.add('hint-error');
    } else {
      estimateHintEl.textContent = `Estimated payout: ${formatAmount(cappedPayout)} xDAI`;
      estimateHintEl.classList.remove('hint-error');
    }
  } catch {
    amountExceedsCap = false;
    estimateHintEl.textContent = 'Estimated payout: invalid CRC amount';
    estimateHintEl.classList.remove('hint-error');
  }
  setStatus();
}

function formatAmount(amountWei, maxDecimals = 4) {
  const raw = formatEther(amountWei);
  const [whole, frac = ''] = raw.split('.');
  const trimmed = frac.slice(0, maxDecimals).replace(/0+$/, '');
  return trimmed.length > 0 ? `${whole}.${trimmed}` : whole;
}

async function runPreflightChecks(address) {
  const client = getClient();
  const [human, claimed] = await Promise.all([
    client.readContract({
      address: HUB_ADDRESS,
      abi: hubAbi,
      functionName: 'isHuman',
      args: [address],
    }),
    client.readContract({
      address: FAUCET_ADDRESS,
      abi: faucetAbi,
      functionName: 'accountXDAIClaimed',
      args: [address],
    }),
  ]);
  return { human, claimed };
}

function getAutoMintAmount(shortfall) {
  const percentBuffer = shortfall * AUTO_MINT_BUFFER_BPS / 10_000n;
  const buffer = percentBuffer > MIN_AUTO_MINT_BUFFER ? percentBuffer : MIN_AUTO_MINT_BUFFER;
  return shortfall + buffer;
}

async function submitClaim() {
  if (!connectedAddress) {
    showResult('error', 'Connect a wallet in the host app first.');
    return;
  }

  const crcAmountRaw = crcAmountInput.value.trim();
  const recipientRaw = recipientInput.value.trim();

  let value;
  try {
    value = parseUnits(crcAmountRaw, 18);
    if (value <= 0n) throw new Error('Amount must be greater than 0.');
  } catch {
    showResult('error', 'Invalid CRC amount.');
    return;
  }

  let recipientData = '0x';
  if (recipientRaw) {
    if (!isAddress(recipientRaw)) {
      showResult('error', 'Recipient must be a valid address.');
      return;
    }
    recipientData = encodeAbiParameters([{ type: 'address' }], [getAddress(recipientRaw)]);
  }

  claimBtn.disabled = true;
  showResult('pending', 'Requesting claim transaction approval...');

  try {
    const client = getClient();

    const [trusted, balance] = await Promise.all([
      client.readContract({
        address: HUB_ADDRESS,
        abi: hubAbi,
        functionName: 'isTrusted',
        args: [FAUCET_ADDRESS, TOKEN_AVATAR_ADDRESS],
      }),
      client.readContract({
        address: HUB_ADDRESS,
        abi: hubAbi,
        functionName: 'balanceOf',
        args: [connectedAddress, TOKEN_ID],
      }),
    ]);

    if (!trusted) {
      showResult('error', 'Selected token avatar is not trusted by this faucet.');
      return;
    }

    const transactions = [];
    let usedAutoMint = false;

    if (balance < value) {
      const shortfall = value - balance;
      const mintAmount = getAutoMintAmount(shortfall);
      usedAutoMint = true;

      const groupMintData = encodeFunctionData({
        abi: hubAbi,
        functionName: 'groupMint',
        args: [TOKEN_AVATAR_ADDRESS, [connectedAddress], [mintAmount], '0x'],
      });
      transactions.push({ to: HUB_ADDRESS, data: groupMintData, value: '0' });

      showResult(
        'pending',
        `Low gCRC balance detected. Minting ${formatAmount(mintAmount)} gCRC first, then sending to faucet...`
      );
    }

    const transferData = encodeFunctionData({
      abi: hubAbi,
      functionName: 'safeTransferFrom',
      args: [connectedAddress, FAUCET_ADDRESS, TOKEN_ID, value, recipientData],
    });
    transactions.push({ to: HUB_ADDRESS, data: transferData, value: '0' });

    const hashes = await sendTransactions(transactions);

    showResult(
      'success',
      `${usedAutoMint ? 'Mint + claim transactions sent:' : 'Claim transaction sent:'}<br>${hashes
        .map((hash) => `<a href="https://gnosisscan.io/tx/${hash}" target="_blank">${hash}</a>`)
        .join('<br>')}`
    );
  } catch (error) {
    showResult('error', `Claim failed: ${decodeError(error)}`);
  } finally {
    claimBtn.disabled = false;
  }
}

claimBtn.addEventListener('click', submitClaim);
crcAmountInput.addEventListener('input', updateEstimatedPayout);

onWalletChange(async (address) => {
  try {
    connectedAddress = address ? getAddress(address) : null;
  } catch {
    connectedAddress = null;
  }

  // Reset preflight state
  isHuman = null;
  claimedAmount = 0n;
  remainingCap = CAP;
  setStatus();
  updateEstimatedPayout();

  if (!connectedAddress) return;

  try {
    const check = runPreflightChecks(connectedAddress);
    preflight = check;
    const result = await check;
    // Ignore if wallet changed during the check
    if (preflight !== check) return;
    isHuman = result.human;
    claimedAmount = result.claimed;
    remainingCap = CAP > claimedAmount ? CAP - claimedAmount : 0n;
  } catch {
    // On error, stay permissive — contract will enforce
    isHuman = true;
    claimedAmount = 0n;
    remainingCap = CAP;
  }
  setStatus();
  updateEstimatedPayout();
});

setStatus();
updateEstimatedPayout();
