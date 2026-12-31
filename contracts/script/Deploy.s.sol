// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {NearLogLightClient} from "../src/NearLogLightClient.sol";
import {ConfidentialInvoiceVault} from "../src/ConfidentialInvoiceVault.sol";

contract DeploySealPay is Script {
    function run() external {
        uint256 deployerKey = vm.envUint("BSC_DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(deployerKey);

        NearLogLightClient lightClient = new NearLogLightClient();
        ConfidentialInvoiceVault vault = new ConfidentialInvoiceVault(address(lightClient));

        vm.stopBroadcast();

        console2.log("NearLogLightClient:", address(lightClient));
        console2.log("ConfidentialInvoiceVault:", address(vault));
    }
}
