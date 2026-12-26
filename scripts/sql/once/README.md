One-time data fixes for the live database. The deploy job runs each new file here
once, after the schema files and before the new code goes live, and records it in
the table ohshi_applied_sql. A file goes in only through a pull request that names it,
because merging that pull request is the owner's approval to change live data.
Each file must be safe to run once: change only the rows it names.
