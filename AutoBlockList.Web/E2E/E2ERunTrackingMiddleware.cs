using System.Text.RegularExpressions;

namespace AutoBlockList.Web.E2E
{
	/// <summary>
	/// E2E only: counts the convert and remove-all requests that are still running on the server and answers
	/// GET /e2e/active-runs with the count. A run goes on after the page that started it is gone, and Umbraco's
	/// content cache fails and wedges the site when another save lands while the run saves, so a spec waits for 0
	/// before it deletes or creates anything.
	/// </summary>
	internal class E2ERunTrackingMiddleware
	{
		private static readonly Regex RunRoute = new("/AutoBlockListApi/(Convert|RemoveAll)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
		private static int _active;

		private readonly RequestDelegate _next;

		public E2ERunTrackingMiddleware(RequestDelegate next)
		{
			_next = next;
		}

		public async Task InvokeAsync(HttpContext context)
		{
			var path = context.Request.Path.Value ?? string.Empty;
			if (path.Equals("/e2e/active-runs", StringComparison.OrdinalIgnoreCase))
			{
				await context.Response.WriteAsync(Volatile.Read(ref _active).ToString());
				return;
			}

			if (!RunRoute.IsMatch(path))
			{
				await _next(context);
				return;
			}

			Interlocked.Increment(ref _active);
			try
			{
				await _next(context);
			}
			finally
			{
				Interlocked.Decrement(ref _active);
			}
		}
	}
}
