// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {YieldSweep} from "../../../src/charters/yield/YieldSweep.sol";
import {YieldSweepFactory} from "../../../src/charters/yield/YieldSweepFactory.sol";
import {LoanGuardV2} from "../../../src/charters/loan/LoanGuardV2.sol";
import {LoanGuardFactoryV2} from "../../../src/charters/loan/LoanGuardFactoryV2.sol";
import {GridBand} from "../../../src/charters/grid/GridBand.sol";
import {GridBandFactory} from "../../../src/charters/grid/GridBandFactory.sol";
import {RangeKeeper} from "../../../src/charters/range/RangeKeeper.sol";
import {RangeKeeperFactory} from "../../../src/charters/range/RangeKeeperFactory.sol";
import {Blueprint} from "../../../src/charters/lib/Blueprint.sol";
import {PoolOracle} from "../../../src/charters/lib/PoolOracle.sol";
import {IComptrollerSupply} from "../../../src/charters/base/VenusSupply.sol";
import {IComptroller, IPriceOracle} from "../../../src/charters/VenusInterfaces.sol";
import {
    IPancakeV3Factory,
    IPancakeV3Pool,
    INonfungiblePositionManager
} from "../../../src/charters/base/PancakeInterfaces.sol";
import {Swapper} from "../utils/PcsFixture.sol";

interface IERC20S {
    function approve(address, uint256) external returns (bool);
    function allowance(address, address) external view returns (uint256);
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}

interface IVTokenS {
    function mint(uint256) external returns (uint256);
    function borrow(uint256) external returns (uint256);
    function borrowBalanceStored(address) external view returns (uint256);
    function underlying() external view returns (address);
    function getCash() external view returns (uint256);
    function balanceOf(address) external view returns (uint256);
}

interface IComptrollerS {
    function enterMarkets(address[] calldata) external returns (uint256[] memory);
    function oracle() external view returns (address);
    function actionPaused(address, uint8) external view returns (bool);
}

/// DD 02.3: what each Charter kind does when the market under it is paused, short of cash or thin, on a fork of
/// BSC mainnet with the real Venus and PancakeSwap v3. Each test shows the unsafe action halted with nothing moved,
/// then the owner's exit still working. Tests only; no product code. Skips without FORK_URL:
///   FORK_URL=<bsc rpc> forge test --match-contract ForkStress -vv
contract ForkStressTest is Test {
    uint8 constant MINT = 0;
    uint8 constant REDEEM = 1;
    uint8 constant REPAY = 3;

    address constant COMP = 0xfD36E2c2a6789Db23113685031d7F16329158384;
    address constant VUSDC = 0xecA88125a5ADbe82614ffC12D0DB554E2e2867C8;
    address constant USDC = 0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d;
    address constant VUSDT = 0xfD5840Cd36d94D7229439859C0112a4185BC0255;
    address constant USDT = 0x55d398326f99059fF775485246999027B3197955;
    address constant VBTC = 0x882C173bC7Ff3b7786CA16dfeD3DFFfb9Ee7847B;
    address constant WBNB = 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c;
    address constant PCS = 0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865;
    address constant NPM = 0x46A15B0b27311cedF172AB29E4f4766fbE7F4364;

    address owner = makeAddr("stress-owner");
    address keel = makeAddr("stress-executor");
    IComptrollerS comp = IComptrollerS(COMP);

    function setUp() public {
        string memory url = vm.envOr("FORK_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(url);
        require(block.chainid == 56, "fork BSC mainnet");
        console2.log("fork block", block.number);
    }

    // ---------------------------------------------------------------- helpers

    /// Venus's own pause flag for (market, action), found by recording the slots actionPaused reads (as in
    /// LoanGuard.fork.t.sol), so the real comptroller code refuses the action.
    function _pause(address market, uint8 action) internal {
        vm.record();
        assertFalse(comp.actionPaused(market, action), "not paused before");
        (bytes32[] memory reads,) = vm.accesses(COMP);
        for (uint256 i; i < reads.length; ++i) {
            bytes32 old = vm.load(COMP, reads[i]);
            if (old != bytes32(0)) continue;
            vm.store(COMP, reads[i], bytes32(uint256(1)));
            try comp.actionPaused(market, action) returns (bool paused) {
                if (paused) return;
                vm.store(COMP, reads[i], old);
            } catch {
                vm.store(COMP, reads[i], old);
            }
        }
        revert("pause flag not found");
    }

    function _sweep() internal returns (YieldSweep s) {
        address[] memory m = new address[](1);
        m[0] = VUSDC;
        YieldSweepFactory f = new YieldSweepFactory(IComptrollerSupply(COMP), m);
        deal(USDC, owner, 1_000e18);
        YieldSweepFactory.Create memory a = YieldSweepFactory.Create({
            p: YieldSweep.Params(VUSDC, 200e18, 300e18, 20e18, 5_000e18, 0),
            expiresAt: uint64(block.timestamp + 30 days),
            tipPerAction: 0,
            tipBudget: 0
        });
        vm.startPrank(owner);
        s = YieldSweep(f.create(a, bytes32("stress")));
        IERC20S(USDC).approve(address(s), 5_000e18);
        IERC20S(VUSDC).approve(address(s), f.vTokenAllowanceFor(VUSDC, 5_000e18));
        vm.stopPrank();
    }

    /// Supply once, then the owner spends down below the floor, so the next act() would withdraw.
    function _sweepSuppliedThenBelowFloor() internal returns (YieldSweep s) {
        s = _sweep();
        s.act();
        assertGt(IVTokenS(VUSDC).balanceOf(owner), 0, "supplied for the owner");
        vm.prank(owner);
        IERC20S(USDC).transfer(address(0xdead), 200e18);
        vm.roll(block.number + 100);
        (uint8 state,,,) = s.preview();
        assertEq(state, 2, "would withdraw");
    }

    function _endAndRevoke(address charter, address[] memory tokens) internal {
        vm.startPrank(owner);
        (bool ok,) = charter.call(abi.encodeWithSignature("end()"));
        assertTrue(ok, "owner can end the charter");
        for (uint256 i; i < tokens.length; ++i) {
            IERC20S(tokens[i]).approve(charter, 0);
            assertEq(IERC20S(tokens[i]).allowance(owner, charter), 0, "owner can revoke");
        }
        vm.stopPrank();
        (bool acted,) = charter.call(abi.encodeWithSignature("act()"));
        assertFalse(acted, "an ended charter cannot act");
    }

    function _two(address a, address b) internal pure returns (address[] memory t) {
        t = new address[](2);
        (t[0], t[1]) = (a, b);
    }

    // ---------------------------------------------------------------- Yield Sweep

    /// Venus pauses supply (MINT) in the market: act() reverts, the owner's stablecoin stays in the wallet.
    function test_stress_yield_supplyPaused_haltsAndOwnerExits() public {
        YieldSweep s = _sweep();
        _pause(VUSDC, MINT);
        uint256 bal = IERC20S(USDC).balanceOf(owner);
        vm.expectRevert();
        s.act();
        assertEq(IERC20S(USDC).balanceOf(owner), bal, "nothing moved");
        assertEq(IVTokenS(VUSDC).balanceOf(owner), 0);
        assertEq(s.grossSupplied(), 0);
        _endAndRevoke(address(s), _two(USDC, VUSDC));
    }

    /// Venus pauses withdrawals (REDEEM): act() reverts, the owner keeps the vTokens in their own wallet.
    function test_stress_yield_withdrawPaused_haltsAndOwnerExits() public {
        YieldSweep s = _sweepSuppliedThenBelowFloor();
        _pause(VUSDC, REDEEM);
        uint256 v = IVTokenS(VUSDC).balanceOf(owner);
        uint256 bal = IERC20S(USDC).balanceOf(owner);
        vm.expectRevert();
        s.act();
        assertEq(IVTokenS(VUSDC).balanceOf(owner), v, "vTokens stay with the owner");
        assertEq(IERC20S(USDC).balanceOf(owner), bal);
        _endAndRevoke(address(s), _two(USDC, VUSDC));
        assertEq(IVTokenS(VUSDC).balanceOf(owner), v, "the owner still holds the vTokens after ending");
    }

    /// Venus has no free cash to pay out: preview says liquidity_short, act() reverts, nothing moves.
    function test_stress_yield_cashShort_haltsAndOwnerExits() public {
        YieldSweep s = _sweepSuppliedThenBelowFloor();
        // Venus tracks its free cash internally; the charter reads it through getCash(), so report none.
        vm.mockCall(VUSDC, abi.encodeWithSignature("getCash()"), abi.encode(uint256(0)));
        assertEq(IVTokenS(VUSDC).getCash(), 0, "market has no free cash");
        (uint8 state,,,) = s.preview();
        assertEq(state, 7, "preview: liquidity_short");
        uint256 v = IVTokenS(VUSDC).balanceOf(owner);
        vm.expectRevert(abi.encodeWithSelector(YieldSweep.NothingToDo.selector, uint8(7)));
        s.act();
        assertEq(IVTokenS(VUSDC).balanceOf(owner), v, "nothing moved");
        _endAndRevoke(address(s), _two(USDC, VUSDC));
        assertEq(IVTokenS(VUSDC).balanceOf(owner), v);
    }

    // ---------------------------------------------------------------- Loan Guard v2

    function _loan(bytes32 salt) internal returns (LoanGuardV2 g) {
        // Collateral in BTC, a USDT loan, then a guard that wants to act once the BTC price falls.
        deal(IVTokenS(VBTC).underlying(), owner, 1e18);
        vm.startPrank(owner);
        IERC20S(IVTokenS(VBTC).underlying()).approve(VBTC, 1e18);
        require(IVTokenS(VBTC).mint(1e18) == 0, "mint");
        address[] memory enter = new address[](1);
        enter[0] = VBTC;
        comp.enterMarkets(enter);
        require(IVTokenS(VUSDT).borrow(20_000e18) == 0, "borrow");
        vm.stopPrank();
        address[] memory m = new address[](1);
        m[0] = VUSDT;
        LoanGuardFactoryV2 f = new LoanGuardFactoryV2(IComptroller(COMP), m);
        (, uint256 hf,,,) = _loanPreviewOf(f, m);
        LoanGuardFactoryV2.Create memory a = LoanGuardFactoryV2.Create({
            p: LoanGuardV2.Params(VUSDT, 0, 0, 30_000e18, 10e18),
            expiresAt: uint64(block.timestamp + 7 days),
            tipPerAction: 0,
            tipBudget: 0
        });
        a.p.trigger = hf - 0.3e18;
        a.p.target = hf - 0.05e18;
        deal(USDT, owner, 30_000e18);
        address predicted = f.predict(owner, a, salt);
        vm.startPrank(owner);
        IERC20S(USDT).approve(predicted, 30_000e18);
        g = LoanGuardV2(f.create(a, salt));
        vm.stopPrank();
        // BTC falls 40%: the guard now wants to repay.
        address oracle = comp.oracle();
        uint256 price = IPriceOracle(oracle).getUnderlyingPrice(VBTC);
        vm.mockCall(
            oracle,
            abi.encodeWithSelector(IPriceOracle.getUnderlyingPrice.selector, VBTC),
            abi.encode(price * 60 / 100)
        );
        (uint8 state,,,,) = g.preview();
        assertEq(state, 1, "would act");
    }

    /// Health of the owner before any guard exists, read through a throwaway guard-free path: Venus liquidity.
    function _loanPreviewOf(LoanGuardFactoryV2, address[] memory)
        internal
        view
        returns (uint8, uint256, uint256, uint256, uint256)
    {
        (bool ok, bytes memory r) =
            COMP.staticcall(abi.encodeWithSignature("getAccountLiquidity(address)", owner));
        require(ok, "liquidity");
        (, uint256 liq,) = abi.decode(r, (uint256, uint256, uint256));
        uint256 debtUsd = IVTokenS(VUSDT).borrowBalanceStored(owner)
            * IPriceOracle(comp.oracle()).getUnderlyingPrice(VUSDT) / 1e18;
        // liquidity = threshold-weighted collateral - debt, so health = (liquidity + debt) / debt.
        return (0, (liq + debtUsd) * 1e18 / debtUsd, 0, 0, 0);
    }

    /// Venus pauses repayments in the debt market: act() reverts, nothing leaves the owner's wallet.
    function test_stress_loan_repayPaused_haltsAndOwnerExits() public {
        LoanGuardV2 g = _loan("repay-paused");
        _pause(VUSDT, REPAY);
        uint256 bal = IERC20S(USDT).balanceOf(owner);
        uint256 debt = IVTokenS(VUSDT).borrowBalanceStored(owner);
        vm.prank(keel);
        vm.expectRevert();
        g.act();
        assertEq(IERC20S(USDT).balanceOf(owner), bal, "nothing moved");
        assertEq(IVTokenS(VUSDT).borrowBalanceStored(owner), debt);
        assertEq(g.spent(), 0);
        address[] memory t = new address[](1);
        t[0] = USDT;
        _endAndRevoke(address(g), t);
    }

    /// Venus cannot price the debt market (oracle returns zero): Venus reports a price error, act() reverts, nothing moves.
    function test_stress_loan_priceUnavailable_haltsAndOwnerExits() public {
        LoanGuardV2 g = _loan("no-price");
        vm.mockCall(
            comp.oracle(),
            abi.encodeWithSelector(IPriceOracle.getUnderlyingPrice.selector, VUSDT),
            abi.encode(uint256(0))
        );
        uint256 bal = IERC20S(USDT).balanceOf(owner);
        vm.prank(keel);
        // Venus refuses the health read itself (error 13, PRICE_ERROR) before the guard reaches its own price check.
        vm.expectRevert(abi.encodeWithSelector(LoanGuardV2.VenusError.selector, uint256(13)));
        g.act();
        assertEq(IERC20S(USDT).balanceOf(owner), bal, "nothing moved");
        assertEq(g.spent(), 0);
        vm.clearMockedCalls();
        address[] memory t = new address[](1);
        t[0] = USDT;
        _endAndRevoke(address(g), t);
    }

    // ---------------------------------------------------------------- Grid Band

    function _grid(uint256 orderQuote) internal returns (GridBand g, address pool, Swapper sw) {
        pool = IPancakeV3Factory(PCS).getPool(WBNB, USDT, 500);
        address[] memory pools = new address[](1);
        pools[0] = pool;
        GridBandFactory f = new GridBandFactory(IPancakeV3Factory(PCS), pools);
        (, int24 t,,,,,) = IPancakeV3Pool(pool).slot0();
        int24 bt = IPancakeV3Pool(pool).token0() == WBNB ? t : -t;
        address[] memory ex = new address[](1);
        ex[0] = keel;
        GridBandFactory.Create memory a;
        a.p = GridBand.Params(
            pool, WBNB, bt - 1250, 200, 6, orderQuote, 0, orderQuote * 10, 10e18, 300, 20, 30, 5000
        );
        a.expiresAt = uint64(block.timestamp + 30 days);
        a.executors = ex;
        a.fullFrom = 6;
        deal(USDT, owner, orderQuote * 10);
        vm.startPrank(owner);
        g = GridBand(f.create(a, bytes32("stress")));
        IERC20S(USDT).approve(address(g), orderQuote * 10);
        IERC20S(WBNB).approve(address(g), 10e18);
        vm.stopPrank();
        sw = new Swapper();
        deal(WBNB, address(sw), 1e30);
        deal(USDT, address(sw), 1e30);
    }

    function _toLevel(Swapper sw, address pool, int24 baseTick, bool settle) internal {
        bool b0 = IPancakeV3Pool(pool).token0() == WBNB;
        sw.swapTo(IPancakeV3Pool(pool), b0 ? baseTick : -baseTick);
        if (settle) {
            vm.warp(block.timestamp + 400);
            vm.roll(block.number + 400);
        }
    }

    /// The order is larger than the pool can fill within the charter's slippage bound: act() reverts
    /// (FillTooSmall), nothing moves, the owner ends the charter.
    function test_stress_grid_orderBeyondLiquidity_haltsAndOwnerExits() public {
        (GridBand g, address pool, Swapper sw) = _grid(50_000_000e18);
        _toLevel(sw, pool, g.level(5) - 20, true);
        uint256 q = IERC20S(USDT).balanceOf(owner);
        uint256 b = IERC20S(WBNB).balanceOf(owner);
        vm.prank(keel);
        vm.expectPartialRevert(GridBand.FillTooSmall.selector);
        g.act();
        assertEq(IERC20S(USDT).balanceOf(owner), q, "nothing moved");
        assertEq(IERC20S(WBNB).balanceOf(owner), b);
        _endAndRevoke(address(g), _two(USDT, WBNB));
    }

    /// A sudden move in the same block (spot far from the time-weighted price, as in a thin or manipulated pool):
    /// act() reverts (PriceUnsettled), nothing moves, the owner ends the charter.
    function test_stress_grid_spotShock_haltsAndOwnerExits() public {
        (GridBand g, address pool, Swapper sw) = _grid(100e18);
        _toLevel(sw, pool, g.level(5) - 20, false);
        uint256 q = IERC20S(USDT).balanceOf(owner);
        vm.prank(keel);
        vm.expectPartialRevert(PoolOracle.PriceUnsettled.selector);
        g.act();
        assertEq(IERC20S(USDT).balanceOf(owner), q, "nothing moved");
        _endAndRevoke(address(g), _two(USDT, WBNB));
    }

    // ---------------------------------------------------------------- Range Keeper

    function _keeper() internal returns (RangeKeeper k, address pool) {
        pool = IPancakeV3Factory(PCS).getPool(WBNB, USDT, 500);
        address[] memory pools = new address[](1);
        pools[0] = pool;
        bytes memory init = Blueprint.initcodeFor(type(RangeKeeper).creationCode);
        address bp;
        assembly {
            bp := create(0, add(init, 32), mload(init))
        }
        RangeKeeperFactory f = new RangeKeeperFactory(INonfungiblePositionManager(NPM), bp, pools);
        (, int24 t,,,,,) = IPancakeV3Pool(pool).slot0();
        int24 sp = IPancakeV3Pool(pool).tickSpacing();
        int24 lower = ((t - 600) / sp) * sp;
        address t0 = IPancakeV3Pool(pool).token0();
        address t1 = IPancakeV3Pool(pool).token1();
        deal(t0, owner, 1e24);
        deal(t1, owner, 1e24);
        vm.startPrank(owner);
        IERC20S(t0).approve(NPM, type(uint256).max);
        IERC20S(t1).approve(NPM, type(uint256).max);
        (uint256 id,,,) = INonfungiblePositionManager(NPM)
            .mint(
                INonfungiblePositionManager.MintParams(
                    t0,
                    t1,
                    IPancakeV3Pool(pool).fee(),
                    lower,
                    lower + 1200,
                    1e21,
                    1e21,
                    0,
                    0,
                    owner,
                    block.timestamp
                )
            );
        address[] memory ex = new address[](1);
        ex[0] = keel;
        RangeKeeperFactory.Create memory a;
        a.p = RangeKeeper.Params(pool, 0, true, 600, 20, 50, 20, 100, 500, 1 hours, 3);
        a.expiresAt = uint64(block.timestamp + 30 days);
        a.executors = ex;
        a.userSalt = bytes32("stress");
        (bool ok,) = NPM.call(
            abi.encodeWithSignature(
                "safeTransferFrom(address,address,uint256,bytes)", owner, address(f), id, abi.encode(a)
            )
        );
        require(ok, "grant");
        vm.stopPrank();
        k = RangeKeeper(INonfungiblePositionManager(NPM).ownerOf(id));
    }

    /// Out of range long enough to act, then a sudden swing in the same block: act() reverts (PriceUnsettled),
    /// the position NFT stays in the keeper, and end() returns it to the owner in one call.
    function test_stress_range_spotShock_haltsAndOwnerExits() public {
        (RangeKeeper k, address pool) = _keeper();
        Swapper sw = new Swapper();
        deal(IPancakeV3Pool(pool).token0(), address(sw), 1e30);
        deal(IPancakeV3Pool(pool).token1(), address(sw), 1e30);
        (,,,,, int24 lo, int24 up,,,,,) = INonfungiblePositionManager(NPM).positions(k.tokenId());
        sw.swapTo(IPancakeV3Pool(pool), up + 300);
        vm.warp(block.timestamp + 3700);
        vm.roll(block.number + 3700);
        sw.swapTo(IPancakeV3Pool(pool), lo - 600);
        uint256 id = k.tokenId();
        vm.prank(keel);
        vm.expectPartialRevert(PoolOracle.PriceUnsettled.selector);
        k.act();
        assertEq(INonfungiblePositionManager(NPM).ownerOf(id), address(k), "position untouched");
        assertEq(k.rebalances(), 0);
        vm.prank(owner);
        k.end();
        assertEq(INonfungiblePositionManager(NPM).ownerOf(id), owner, "end() returns the position");
    }
}
