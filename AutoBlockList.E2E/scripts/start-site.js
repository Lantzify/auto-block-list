// Runs the demo site from its own published copy with a fresh database, so test runs never
// touch the demo site's own database, NuCache or Examine indexes under umbraco/Data.
const { execFileSync, spawn } = require('node:child_process');
const { rmSync } = require('node:fs');
const path = require('node:path');

const site = path.join(__dirname, '..', '.site');

execFileSync('dotnet', ['publish', path.join(__dirname, '..', '..', 'AutoBlockList.Web'), '-c', 'Release', '-o', site, '--nologo', '-v', 'q'], { stdio: 'inherit' });
rmSync(path.join(site, 'umbraco', 'Data'), { recursive: true, force: true });

const server = spawn('dotnet', ['AutoBlockList.Web.dll', '--urls', process.env.URL], {
	cwd: site,
	stdio: 'inherit',
	env: {
		...process.env,
		ASPNETCORE_ENVIRONMENT: 'Development',
		Umbraco__CMS__Unattended__InstallUnattended: 'true',
		Umbraco__CMS__Unattended__UnattendedUserName: 'E2E',
		Umbraco__CMS__Unattended__UnattendedUserEmail: process.env.UMBRACO_USER_LOGIN,
		Umbraco__CMS__Unattended__UnattendedUserPassword: process.env.UMBRACO_USER_PASSWORD,
		// The specs rely on the package's default formats, whatever the demo site's appsettings say.
		AutoBlockList__AliasFormatting: '{0}BL',
		AutoBlockList__NameFormatting: '[Block list] - {0}',
	},
});
server.on('exit', (code) => process.exit(code ?? 0));
