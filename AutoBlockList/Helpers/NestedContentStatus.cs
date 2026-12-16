using Newtonsoft.Json.Linq;
using AutoBlockList.Constants;

namespace AutoBlockList.Helpers
{
	internal static class NestedContentStatus
	{
		private const string NcAliasKey = "ncContentTypeAlias";

		/// <summary>
		/// True when a Block List value holds the same items as a Nested Content value: the same number
		/// of items with the same element types in the same order, and the same for Nested Content inside
		/// each item. Values inside items aren't compared.
		/// Empty Nested Content has nothing to copy, so it's converted whatever the Block List holds.
		/// Block List stores element types by key, so <paramref name="contentTypeAliases"/> maps each key to its alias.
		/// </summary>
		public static bool IsConverted(string? ncJson, string? blJson, string aliasFormatting, IReadOnlyDictionary<Guid, string> contentTypeAliases)
		{
			if (!TryReadNestedContent(ncJson, out var ncItems))
				return false;

			if (ncItems.Count == 0)
				return true;

			return TryReadBlockList(blJson, out var blItems) && Matches(ncItems, blItems, aliasFormatting, contentTypeAliases);
		}

		private static bool Matches(List<JObject> ncItems, List<JObject> blItems, string aliasFormatting, IReadOnlyDictionary<Guid, string> contentTypeAliases)
		{
			// Empty or missing on both sides matches (an empty list on each side falls out of this too).
			if (ncItems.Count != blItems.Count)
				return false;

			for (var i = 0; i < ncItems.Count; i++)
			{
				var ncItem = ncItems[i];
				var blItem = blItems[i];

				// Same element type in the same position, compared by alias.
				var ncAlias = ncItem.Value<string>(NcAliasKey);
				if (string.IsNullOrEmpty(ncAlias)
					|| !Guid.TryParse(blItem.Value<string>("contentTypeKey"), out var blKey)
					|| !contentTypeAliases.TryGetValue(blKey, out var blAlias)
					|| !string.Equals(ncAlias, blAlias, StringComparison.OrdinalIgnoreCase))
					return false;

				// Same for each Nested Content value inside the item, against the aliasFormatting property on the block.
				foreach (var property in ncItem.Properties().Where(x => !AutoBlockListConstants.DefaultNC.Contains(x.Name)))
				{
					if (!TryReadNestedContent(property.Value, out var nestedNc, requireItems: true))
						continue; // not a Nested Content value, so not compared

					TryReadBlockList(blItem[string.Format(aliasFormatting, property.Name)], out var nestedBl);

					if (!Matches(nestedNc, nestedBl, aliasFormatting, contentTypeAliases))
						return false;
				}
			}

			return true;
		}

		private static bool TryReadNestedContent(string? json, out List<JObject> items)
		{
			items = new List<JObject>();

			if (string.IsNullOrWhiteSpace(json))
				return true; // missing

			return TryReadNestedContent(Parse(json), out items);
		}

		// requireItems: inside an item, a value only counts as Nested Content when it is an array of items with an element type.
		private static bool TryReadNestedContent(JToken? token, out List<JObject> items, bool requireItems = false)
		{
			items = new List<JObject>();

			if (token is JValue { Type: JTokenType.String } text)
				token = Parse(text.Value<string>());

			if (token == null || token.Type == JTokenType.Null)
				return !requireItems;

			if (token is not JArray array)
				return false;

			if (array.Any(x => x is not JObject))
				return false;

			items = array.Cast<JObject>().ToList();

			return !requireItems || items.Count == 0 || items.All(x => x.ContainsKey(NcAliasKey));
		}

		private static bool TryReadBlockList(string? json, out List<JObject> items)
		{
			items = new List<JObject>();

			return string.IsNullOrWhiteSpace(json) || TryReadBlockList(Parse(json), out items);
		}

		private static bool TryReadBlockList(JToken? token, out List<JObject> items)
		{
			items = new List<JObject>();

			if (token is JValue { Type: JTokenType.String } text)
				token = Parse(text.Value<string>());

			if (token == null || token.Type == JTokenType.Null)
				return true; // missing

			if (token is not JObject blockList)
				return false;

			// Order and count come from the layout, which is what the editor sees and the site renders.
			var layout = blockList["layout"]?["Umbraco.BlockList"];
			if (layout == null || layout.Type == JTokenType.Null)
				return true;

			if (layout is not JArray layoutItems)
				return false;

			var contentData = blockList["contentData"];
			if (contentData is not JArray dataItems || dataItems.Any(x => x is not JObject))
				return layoutItems.Count == 0;

			var byUdi = new Dictionary<string, JObject>(StringComparer.OrdinalIgnoreCase);
			foreach (var data in dataItems.Cast<JObject>())
			{
				var udi = data.Value<string>("udi");
				if (!string.IsNullOrEmpty(udi))
					byUdi.TryAdd(udi, data);
			}

			foreach (var entry in layoutItems)
			{
				var contentUdi = (entry as JObject)?.Value<string>("contentUdi");
				if (string.IsNullOrEmpty(contentUdi) || !byUdi.TryGetValue(contentUdi, out var item))
					return false; // a layout entry with no block behind it

				items.Add(item);
			}

			return true;
		}

		private static JToken? Parse(string? json)
		{
			if (string.IsNullOrWhiteSpace(json))
				return null;

			// Plain text is the common case and is not JSON: check the first character instead of letting the parser throw.
			var first = json.AsSpan().TrimStart()[0];
			if (first != '[' && first != '{')
				return new JValue(json); // callers treat a plain value as not matching

			try
			{
				return JToken.Parse(json);
			}
			catch (Newtonsoft.Json.JsonReaderException)
			{
				return new JValue(json); // malformed JSON: not converted
			}
		}
	}
}
